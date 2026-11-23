import { readFileSync } from 'node:fs'; import { randomUUID } from 'node:crypto';
const state = JSON.parse(readFileSync('state.json')); const cookie = state.cookies.map(c=>`${c.name}=${c.value}`).join('; ');
const ws='guest-ws-halcyon-health';
const snap = await (await fetch(`http://localhost:5173/v1/workspaces/${ws}/snapshot`,{headers:{cookie}})).json();
const st = snap.stageLists[0].stages; console.log(st.map(s=>s.name));
const I=(n)=>`0b000000-0000-7000-8000-0000000000${n}`;
for (const [n, i] of [['38',0],['46',1],['43',0]]) {
  const r = await fetch('http://localhost:5173/v1/commands/set_started',{method:'POST',headers:{'content-type':'application/json',cookie},body:JSON.stringify({commandId:randomUUID(),issuedAt:new Date().toISOString(),workspaceId:ws,itemId:I(n),started:true,stageId:st[i].id})});
  console.log(n, r.status, await r.text());
}
