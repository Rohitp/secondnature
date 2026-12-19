import type { Client } from "@libsql/client";
import type { Run } from "../workflow/runs.js";
import { agentName } from "../actor.js";
import { noteRole, plain, roleName } from "./words.js";

type Agent = {
  repo:string; session?:string|null; parent?:string|null; name:string; tool?:string; branch:string;
  run?:string; start?:string; end?:string; at?:string; state:string; question:number; sent?:string; noteBranch?:string;
};
type Event = {
  repo_id:string; branch:string; who:string; tool?:string; session?:string|null;
  state:string; text:string; at:string;
};
type Mark = { kind:string; at:number; text:string; question?:number };
type Lane = {
  id:string; repo:string; branch:string; name:string; tool?:string; parent?:string|null;
  start:number; end:number; live:boolean; marks:Mark[]; run?:string; session?:string|null;
};

export async function activity(db:Client, repo:string|null, from:number, to:number) {
  const range = [new Date(from).toISOString(),new Date(to).toISOString(),repo,repo];
  const { rows } = await db.execute({
    sql: `SELECT * FROM posted_notes WHERE at BETWEEN ? AND ? AND (? IS NULL OR repo_id=?)
          UNION ALL
          SELECT repo_id,branch,who,'decision',text,created_at,session,tool FROM records
          WHERE kind='decision' AND removed_at IS NULL AND created_at BETWEEN ? AND ? AND (? IS NULL OR repo_id=?)
          UNION ALL
          SELECT repo_id,branch,'agent','handoff',text,created_at,session,tool FROM handoffs
          WHERE created_at BETWEEN ? AND ? AND (? IS NULL OR repo_id=?)
          ORDER BY at`,
    args: [...range,...range,...range],
  });
  return rows as unknown as Event[];
}

const time = Date.parse;
const key = (...parts:unknown[]) => JSON.stringify(parts);
const distance = (l:Lane, at:number) => Math.max(0,l.start-at,at-l.end);
const closest = (rows:Lane[], at:number) => rows.sort((a,b) => distance(a,at)-distance(b,at))[0];

export function timeline(runs:Run[], agents:Agent[], events:Event[], from:number, to:number, now:number, single=false) {
  const lanes:Lane[] = [];
  for (const r of runs) {
    const id = (session:string) => key(r.repo_id,r.id,session);
    const group:Lane[] = r.sessions.map(s => {
      const parent = s.parent_session || s.launched_by;
      return { id:id(s.id), repo:r.repo_id, run:r.id, session:s.id, branch:s.branch || "",
        name:roleName(s.role), tool:s.tool, parent:parent && id(parent),
        start:time(s.started_at), end:time(s.ended_at), live:false, marks:[] };
    });
    lanes.push(...group);
    for (const h of r.handoffs || []) {
      const at = time(h.at);
      // Only a lane of that role that was running then (give or take a few minutes) gets the mark.
      const byRole = (role:string) => closest(group.filter(l => l.name === roleName(role) && distance(l,at) <= 300000), at);
      const sender = byRole(h.from_role), recipient = byRole(h.to_role);
      if (h.kind === "started") {
        if (recipient && sender && recipient !== sender) recipient.parent ||= sender.id;
        continue;
      }
      if (at < from || at > to) continue;
      const verb = {handoff:"handed work to",approved:"approved work from",review_rejected:"sent work back to",rework:"made a follow-up fix for"}[h.kind];
      const who = agentName(roleName(h.from_role),sender?.tool);
      const target = ["everyone","board"].includes(h.to_role) ? h.to_role : agentName(roleName(h.to_role),recipient?.tool);
      (sender || recipient)?.marks.push({kind:h.kind,at,text:who+" "+verb+" "+target+(h.note ? ". "+plain(h.note) : ".")});
    }
  }
  // Presence can extend a saved snapshot. Never extend an older run of the same session.
  for (const a of agents) {
    const start = time(a.start || a.at || "");
    if (!Number.isFinite(start)) continue;
    let lane = lanes.find(l => l.repo === a.repo && l.run === a.run && a.session && l.session === a.session);
    if (!lane && single) continue;
    if (!lane) {
      lane = { id:key(a.repo,a.session,a.branch,a.name),session:a.session,repo:a.repo,branch:a.branch,
        name:a.name,tool:a.tool,start,end:time(a.end || a.at || a.start!),live:false,marks:[] };
      lanes.push(lane);
    }
    lane.name = a.name;
    lane.live = a.state === "working";
    lane.end = lane.live ? now : Math.max(lane.end,time(a.at || a.end || a.start!));
  }
  for (const a of agents) {
    if (!a.parent) continue;
    const child = lanes.find(l => l.repo === a.repo && l.session === a.session && l.run === a.run);
    const parent = lanes.find(l => l.repo === a.repo && l.session === a.parent);
    if (child && parent && !child.parent) child.parent = parent.id;
  }
  for (const n of events) {
    const at = time(n.at);
    if (at < from || at > to) continue;
    const name = noteRole(n.who);
    let lane = closest(lanes.filter(l => l.repo === n.repo_id &&
      (n.session ? l.session === n.session : l.name.toLowerCase() === name && (!l.branch || l.branch === n.branch))),at);
    if (!lane && (single || n.state === "handoff")) continue;
    if (!lane) {
      lane = {id:key(n.repo_id,n.session,n.branch,name),repo:n.repo_id,session:n.session,branch:n.branch,
        name,tool:n.tool,start:at,end:at,live:false,marks:[]};
      lanes.push(lane);
    }
    // Hand-offs are written when a scan reads the session, which can be hours after it ended: only mark ones
    // written while the session ran or soon after, so a mark never sits far from the work it describes.
    if (n.state === "handoff" && (at < lane.start - 300000 || at > lane.end + 900000)) continue;
    const waiting = n.state === "waiting" && agents.find(a => a.repo === n.repo_id && a.at === n.at &&
      a.name === name && (a.noteBranch || a.branch) === n.branch && a.state === "waiting" && !a.sent);
    const kind = waiting ? "waiting" : n.state === "decision" || n.state === "handoff" ? n.state : "note";
    const verb = waiting ? "asks" : kind === "handoff" ? "left a hand-off" : n.state === "decision" ? "decided" : n.state === "done" ? "finished a step" : "wrote";
    lane.marks.push({kind,at,text:agentName(kind === "handoff" ? lane.name : name,n.tool)+" "+verb+" — "+plain(n.text),
      question:waiting ? waiting.question : undefined});
    if (!lane.run) {
      lane.start = Math.min(lane.start,at);
      lane.end = Math.max(lane.end,at);
    }
  }

  const visible = lanes.filter(l => (l.end >= from && l.start <= to) || l.marks.length)
    .sort((a,b) => a.start-b.start);
  const rows: (Lane & {depth:number; wave:number; startsBefore:boolean; endsAfter:boolean})[] = [];
  const seen = new Set<Lane>();
  function visit(l:Lane, depth:number, wave:number) {
    if (seen.has(l)) return;
    seen.add(l);
    rows.push({...l,branch:plain(l.branch),depth,wave,startsBefore:l.start<from,endsAfter:l.end>to,
      marks:l.marks.sort((a,b) => a.at-b.at)});
    let previous = -Infinity, batch = 0;
    for (const child of visible.filter(c => c.parent === l.id)) {
      // Keep the old Waves view's four-minute gap between batches.
      if (child.start-previous > 240000) batch++;
      previous = child.start;
      visit(child,depth+1,batch);
    }
  }
  for (const l of visible) if (!l.parent || !visible.some(p => p.id === l.parent)) visit(l,0,0);
  for (const l of visible) visit(l,0,0);
  return {from,to,now,rows};
}
