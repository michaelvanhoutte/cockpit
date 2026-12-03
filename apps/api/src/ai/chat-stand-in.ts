import type { AiService } from './index.js';
import { readProposal } from './note-texts.js';

/**
 * What the browser tier's stack answers a capture's screenshot with (`CLEAN_UP_STAND_IN`, "Capture: a captured chat screenshot
 * is never seen by the reading", issue 2149): one answer, read through the reader a model's answer goes through, so the wait,
 * the write and the row are driven for real. That stack has no model key on purpose, and a capture with words, or with no
 * image, is never handed to this: it is read, or left as it is, exactly as with no key.
 *
 * **The answer is recorded, not invented**: it is the real model's answer to the Els Maes screenshot in the contract run
 * (apps/api/tests/contract/screenshots/els-march-invoice.png, read by `clean-up-a-note.v25`), trimmed to what the walk reads. The
 * one thing worked out here is the day it names, *Friday* counted from the day the capture was made, which the real model does
 * from the same day it is told, so the walk never meets a due date that has gone by. Whether the real model still answers so is
 * that suite's question.
 */
const RECORDED = {
  language: 'English',
  chat: { isChat: true, app: 'WhatsApp', sender: 'Els Maes', messages: 'Can you send me the March invoice before Friday?' },
  title: 'Send Els the March invoice',
  message: 'Els Maes asked on WhatsApp: "Can you send me the March invoice before Friday?" Send her the March invoice.',
  readings: [],
  nextAction: 'Send the March invoice to Els',
};

/** The first Friday after a day, `YYYY-MM-DD`: *before Friday* counted as the clean-up's rule counts a weekday. */
function fridayAfter(date: string): string {
  const day = new Date(`${date}T00:00:00Z`);
  do day.setUTCDate(day.getUTCDate() + 1);
  while (day.getUTCDay() !== 5);
  return day.toISOString().slice(0, 10);
}

const notStoodIn = (): never => {
  throw new Error('the clean-up stand-in answers only a capture’s screenshot');
};

/** The service the job is handed where the stand-in is set and the capture holds images. */
export const CLEAN_UP_STAND_IN: AiService = {
  cleanUpNote: async (note, _corrections, _stood, day, _callFor, _linkNames, images = []) =>
    readProposal(JSON.stringify({ ...RECORDED, ...(day === null ? {} : { dueDate: fridayAfter(day.date) }) }), images.length > 0 ? { wordless: note.trim() === '' } : undefined),
  resolvePlace: notStoodIn,
  summarisePage: notStoodIn,
  suggestFilings: notStoodIn,
  proposeForClaude: notStoodIn,
  offerSentence: notStoodIn,
  writeAReply: notStoodIn,
  mergeItems: notStoodIn,
  tidyADescription: notStoodIn,
  rewriteADescription: notStoodIn,
  proposeASplit: notStoodIn,
};
