import { expect, it } from "vitest";
import { timeline } from "../src/ui/timeline.js";
import type { Run } from "../src/workflow/runs.js";

const at = (minute:number) => new Date(minute*60000).toISOString();
const run = {
  id:"r",repo_id:"shop",
  sessions:[["builder",2,6],["reviewer",3,8],["coordinator",0,25],["testing",10,12],["other",30,35]]
    .map(([role,start,end]) => ({role,id:role,tool:"codex",branch:"main",started_at:at(Number(start)),ended_at:at(Number(end)),
      parent_session:role === "coordinator" ? null : "coordinator"})),
  handoffs:["handoff","approved","review_rejected"].map((kind,i) => ({
    kind,at:at(3+i),from_role:"builder",to_role:"reviewer",note:"Check this",
  })),
} as Run;
const agent = {repo:"shop",session:"builder",name:"builder",branch:"main",start:at(2),at:at(6),run:"r",state:"working",question:-1};
const event = {repo_id:"shop",session:"builder",who:"builder",branch:"main",at:at(6),text:"Use <private>secret</private> staging",state:"working"};

it("groups siblings into waves, clips real endpoints and extends only live rows",() => {
  const chart = timeline([run],[agent],[],60000,20*60000,20*60000);
  expect(chart.rows.map(l => [l.name,l.depth,l.wave])).toEqual([
    ["coordinator",0,0],["builder",1,1],["reviewer",1,1],["testing",1,2],
  ]);
  expect(chart.rows[0]).toMatchObject({startsBefore:true,endsAfter:true,start:0,end:25*60000});
  expect(chart.rows[1]).toMatchObject({parent:chart.rows[0]!.id,live:true,end:20*60000,endsAfter:false});
  expect(chart.rows[2]).toMatchObject({live:false,end:8*60000});
  expect(timeline([run],[agent],[],0,5*60000,20*60000).rows[1]).toMatchObject({endsAfter:true});
});

it("keeps marks in time order and reserves the waiting mark for unanswered questions",() => {
  const events = [event,{...event,state:"decision",at:at(5.5)},{...event,state:"waiting",at:at(7)},{...event,at:at(22)}];
  const waiting = {...agent,state:"waiting",question:2,at:at(7)};
  const marks = (sent?:string) => timeline([run],[{...waiting,sent}],events,0,20*60000,20*60000).rows[1]!.marks;
  expect(marks().map(m => m.kind)).toEqual(["handoff","approved","review_rejected","decision","note","waiting"]);
  expect(marks().at(-1)?.question).toBe(2);
  expect(JSON.stringify(marks())).not.toContain("secret");
  expect(marks(at(8)).some(m => m.kind === "waiting")).toBe(false);
});

it("leaves out hand-offs written long after a session ended, and role marks from a lane that wasn't running",() => {
  const late = {...event,state:"handoff",session:"testing",who:"agent",at:at(40),text:"Done: tests"};
  const orphan = {...late,session:"gone"};
  const old = {...run,handoffs:[{kind:"handoff",at:at(31),from_role:"testing",to_role:"builder",note:"Late"}]} as Run;
  const chart = timeline([old],[],[late,orphan],0,60*60000,60*60000);
  expect(chart.rows.flatMap(r => r.marks)).toEqual([]);
  expect(chart.rows.some(r => r.session === "gone")).toBe(false);
});
