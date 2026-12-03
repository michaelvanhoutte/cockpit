// Draws the made-up chat screenshots the clean-up's behaviour suite reads
// (apps/api/tests/contract/clean-up-a-note.v25.test.ts, "Capture: a captured chat
// screenshot is never seen by the reading", issue 2149). Every name, number and
// message here is invented; no real conversation is drawn. Run it from anywhere
// with `node apps/api/tests/contract/screenshots/generate.mjs`: it rewrites the
// PNG files beside it, which are checked in so the suite needs no browser.
//
// The look is a generic phone chat: a green bar with the name, bubbles on two
// sides, times and ticks. Nothing is copied from an app's own artwork.

import { chromium } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A message: `me` for the person who took the screenshot, anything else is the other side. `by` names a sender over the bubble in a group. */
const them = (text, time, by) => ({ side: 'them', text, time, by });
const me = (text, time) => ({ side: 'me', text, time });

/** The page of one chat: the header, the days and bubbles, and a text box at the foot. */
function chat({ name, subtitle, initials, group = false, day = 'Today', messages, bar = '#0b6b5d', paper = '#ece5dd' }) {
  const bubbles = messages
    .map((message) => {
      const mine = message.side === 'me';
      const sender = message.by ? `<div class="by" style="color:${colourOf(message.by)}">${escape(message.by)}</div>` : '';
      const ticks = mine ? '<span class="ticks">&#10003;&#10003;</span>' : '';
      return `<div class="row ${mine ? 'mine' : 'theirs'}"><div class="bubble ${mine ? 'out' : 'in'}">${sender}<span class="text">${escape(message.text)}</span><span class="time">${message.time}${ticks}</span></div></div>`;
    })
    .join('');
  return `<!doctype html><meta charset="utf-8"><style>
    * { box-sizing: border-box; }
    body { margin: 0; width: 390px; font: 15px/1.35 -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; background: ${paper}; }
    .status { background: ${bar}; color: #fff; font-size: 12px; padding: 6px 16px 0; display: flex; justify-content: space-between; }
    .head { background: ${bar}; color: #fff; display: flex; align-items: center; gap: 10px; padding: 8px 12px 10px; }
    .back { font-size: 22px; }
    .avatar { width: 38px; height: 38px; border-radius: 50%; background: #9fb8b2; color: #12423a; display: flex; align-items: center; justify-content: center; font-weight: 600; font-size: 14px; }
    .who { flex: 1; } .who b { display: block; font-size: 16px; font-weight: 600; } .who small { opacity: .8; font-size: 12px; }
    .dots { font-size: 20px; letter-spacing: 2px; }
    .chat { padding: 12px 10px 14px; min-height: 520px; }
    .day { text-align: center; margin: 4px 0 12px; } .day span { background: #e1f2fb; color: #54656f; font-size: 12px; padding: 4px 10px; border-radius: 8px; }
    .row { display: flex; margin: 3px 0; } .row.mine { justify-content: flex-end; }
    .bubble { max-width: 78%; padding: 6px 9px 4px; border-radius: 9px; box-shadow: 0 1px 0 rgba(0,0,0,.13); color: #111; }
    .in { background: #fff; border-top-left-radius: 2px; } .out { background: #d9fdd3; border-top-right-radius: 2px; }
    .by { font-size: 13px; font-weight: 600; margin-bottom: 1px; }
    .text { white-space: pre-wrap; } .time { float: right; margin: 6px 0 0 10px; font-size: 11px; color: #667781; }
    .ticks { color: #53bdeb; margin-left: 3px; letter-spacing: -3px; }
    .foot { background: #f0f2f5; padding: 8px 10px; display: flex; gap: 8px; align-items: center; }
    .box { flex: 1; background: #fff; border-radius: 20px; padding: 9px 14px; color: #8696a0; } .send { width: 38px; height: 38px; border-radius: 50%; background: ${bar}; }
  </style>
  <div class="status"><span>9:41</span><span>&#9679;&#9679;&#9679; 5G</span></div>
  <div class="head"><span class="back">&#8592;</span><div class="avatar">${initials}</div><div class="who"><b>${escape(name)}</b><small>${escape(subtitle)}</small></div><span class="dots">&#8942;</span></div>
  <div class="chat"><div class="day"><span>${day}</span></div>${bubbles}</div>
  <div class="foot"><div class="box">Message</div><div class="send"></div></div>`;
}

/** A stable colour per sender name, as a group chat gives each its own. */
function colourOf(name) {
  const colours = ['#b4377a', '#1f7aa8', '#a56a00', '#6b3fa0', '#0b7a43'];
  let sum = 0;
  for (const char of name) sum += char.charCodeAt(0);
  return colours[sum % colours.length];
}

/** A holiday photo: sea, sky, sun and sand drawn in CSS, with no chat on it. */
const photo = `<!doctype html><meta charset="utf-8"><style>
  body { margin: 0; width: 390px; height: 520px; position: relative; overflow: hidden; font-family: sans-serif; }
  .sky { position: absolute; inset: 0 0 45% 0; background: linear-gradient(#5cb3f0, #bfe3fa); }
  .sun { position: absolute; top: 60px; right: 60px; width: 70px; height: 70px; border-radius: 50%; background: #ffd23f; box-shadow: 0 0 40px #ffe58a; }
  .sea { position: absolute; top: 55%; left: 0; right: 0; height: 22%; background: linear-gradient(#1b8fbf, #2aa8c9); }
  .sand { position: absolute; bottom: 0; left: 0; right: 0; height: 24%; background: #ecd9a8; }
  .umbrella { position: absolute; bottom: 12%; left: 90px; width: 110px; height: 56px; border-radius: 110px 110px 0 0; background: repeating-linear-gradient(90deg, #e63946 0 18px, #fff 18px 36px); }
  .pole { position: absolute; bottom: 8%; left: 144px; width: 5px; height: 78px; background: #6b4f2a; }
</style><div class="sky"></div><div class="sun"></div><div class="sea"></div><div class="sand"></div><div class="pole"></div><div class="umbrella"></div>`;

const files = {
  // Her message after your reply is the ask; what came before is context.
  'els-march-invoice.png': chat({
    name: 'Els Maes',
    initials: 'EM',
    subtitle: 'online',
    messages: [
      them('Hi! Did the new samples arrive yesterday?', '09:12'),
      me('Yes, thanks, they all look good', '09:15'),
      them('Great. Can you send me the March invoice before Friday?', '09:20'),
    ],
  }),
  // An earlier ask that was answered, and a newer one after the reply.
  'els-asks-again.png': chat({
    name: 'Els Maes',
    initials: 'EM',
    subtitle: 'last seen today at 10:02',
    messages: [
      them('Can you book the meeting room for the 12th?', '09:02'),
      me('Done, it is booked from 10 to 12', '09:05'),
      them('Perfect, thank you.', '09:06'),
      them('One more thing: please send me the March invoice.', '09:30'),
    ],
  }),
  // A group chat: the name over the bubble is the sender.
  'group-folding-tables.png': chat({
    name: 'Garden club',
    initials: 'GC',
    subtitle: 'Dirk, Sofie, Mira, You',
    group: true,
    messages: [
      them('Thanks everyone for coming on Saturday', '18:01', 'Mira Hendrickx'),
      them('My pleasure, the hall looked lovely', '18:04', 'Sofie Claes'),
      them('Who can bring the folding tables to the clubhouse on the 21st?', '18:07', 'Dirk Peeters'),
    ],
  }),
  // Your message is last: nothing new is asked of you.
  'my-message-last.png': chat({
    name: 'Els Maes',
    initials: 'EM',
    subtitle: 'online',
    messages: [
      them('Thanks for the offer. Could you adjust the delivery date in it?', '14:10'),
      me("Sure, I'll send you the revised quote tomorrow morning", '14:12'),
    ],
  }),
  // One conversation across three screenshots, in order.
  'venue-1.png': chat({
    name: 'Nadia Verbeke',
    initials: 'NV',
    subtitle: 'online',
    day: 'Monday',
    messages: [
      them('Hi, about the venue for the autumn workshop', '08:40'),
      me('Yes, I saw the hall is free on the 3rd of November', '08:44'),
      them('It is, and they gave us a good rate', '08:45'),
    ],
  }),
  'venue-2.png': chat({
    name: 'Nadia Verbeke',
    initials: 'NV',
    subtitle: 'online',
    day: 'Monday',
    messages: [
      me('What does the rate include?', '08:47'),
      them('Tables, chairs and the projector. Coffee is extra', '08:50'),
      me('That works for me', '08:52'),
    ],
  }),
  'venue-3.png': chat({
    name: 'Nadia Verbeke',
    initials: 'NV',
    subtitle: 'online',
    day: 'Monday',
    messages: [
      them('Great. They want a deposit to hold the date', '08:55'),
      them('Please confirm the venue deposit of 400 euro by Monday', '08:56'),
    ],
  }),
  // She states how urgent it is and when.
  'els-urgent.png': chat({
    name: 'Els Maes',
    initials: 'EM',
    subtitle: 'online',
    messages: [me('Morning! Anything you need from me?', '08:01'), them('Yes, this is urgent: please send me the March invoice today', '08:03')],
  }),
  // A Dutch chat.
  'dutch-offerte.png': chat({
    name: 'Joris Maes',
    initials: 'JM',
    subtitle: 'online',
    messages: [
      them('Dag! Ik ben vandaag weer terug op kantoor', '10:11'),
      me('Welkom terug, hoe was de reis?', '10:13'),
      them('Kan je me de offerte van de keuken nog doorsturen voor vrijdag?', '10:20'),
    ],
  }),
  // The look of another chat app: the same kind of conversation, no green.
  'plain-chat-bram.png': chat({
    name: 'Bram Wouters',
    initials: 'BW',
    subtitle: 'Active now',
    bar: '#3b4a6b',
    paper: '#f4f5f9',
    messages: [them('Can you check the lease renewal letter and tell me what you think?', '11:30')],
  }),
};

const html = { ...files, 'beach.png': photo };

const browser = await chromium.launch();
try {
  for (const [name, page] of Object.entries(html)) {
    const tab = await browser.newPage({ viewport: { width: 390, height: 640 }, deviceScaleFactor: 2 });
    await tab.setContent(page);
    await tab.screenshot({ path: `${here}${name}`, fullPage: true, type: 'png' });
    await tab.close();
    console.log(`wrote ${name}`);
  }
} finally {
  await browser.close();
}
