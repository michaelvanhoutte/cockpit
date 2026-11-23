import { readFileSync } from 'node:fs'; import { randomUUID } from 'node:crypto';
const cookie = JSON.parse(readFileSync('state.json')).cookies.map(c=>`${c.name}=${c.value}`).join('; ');
const ws='guest-ws-halcyon-health';
const snap = await (await fetch(`http://localhost:5173/v1/workspaces/${ws}/snapshot`,{headers:{cookie}})).json();
const I=(n)=>`0b000000-0000-7000-8000-0000000000${n}`;
const ids = ['34','36','39','42','44','45','48','49','50','51','55'].map(I);
const filed = new Set(snap.filings.map(f=>f.itemId)); const kids = new Set(snap.children.map(c=>c.childId ?? c.itemId));
const inboxDrop = snap.items.filter(i=>!i.dismissed && !filed.has(i.id) && !kids.has(i.id) && /parking|pen tes|accountant|Tom's notes/.test(i.title)).map(i=>i.id);
for (const itemId of [...ids, ...inboxDrop]) {
  const r = await fetch('http://localhost:5173/v1/commands/set_dismissed',{method:'POST',headers:{'content-type':'application/json',cookie},body:JSON.stringify({commandId:randomUUID(),issuedAt:new Date().toISOString(),workspaceId:ws,itemId,dismissed:true})});
  console.log(itemId.slice(-2), r.status);
}
