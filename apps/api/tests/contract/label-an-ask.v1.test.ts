import { afterAll, describe, expect, it } from 'vitest';
import { A_CONTRACT_RUN, claude, expectAKeyAndARecord } from './support/claude.js';

/**
 * The contract tier for naming what a send asked ("Send to Claude: a way of
 * starting used on every send has to be typed every time…", issue 2144): the real
 * Claude API and the real prompt, a behaviour suite run by hand and only when named -
 * `clean-up-a-note.v24.test.ts`'s class comment says why.
 *
 * **Behaviours, not shapes**: the same ask is given the same label however it is worded
 * and in whatever language, and an ask none of the labels covers is given a new one.
 * Only the model can break these, so nothing below them is faked.
 */

const spent = { calls: 0, input: 0, output: 0 };
const labelling = claude((_model, usage) => {
  spent.calls += 1;
  spent.input += usage.input_tokens;
  spent.output += usage.output_tokens;
});
afterAll(() => console.log(`label-an-ask.v1: ${JSON.stringify(spent)}`));

async function labelled(line: string, request: string, labels: string[]): Promise<string> {
  const answer = await labelling.labelAnAsk({ line, request, labels }, A_CONTRACT_RUN);
  if (!('label' in answer)) throw new Error(`nothing usable came back: ${answer.discarded}`);
  console.log(`labelled "${line}" with [${labels.join(', ')}]: ${answer.label}`);
  return answer.label;
}

describe('Agents', () => {
  it('has a key to ask with and a token to record its calls under', expectAKeyAndARecord);

  describe('what a send asked is named in one word, the same word for the same ask', () => {
    it('gives another wording of a known ask the known label', async () => {
      expect(await labelled('run scoping skill on :', 'Let a Filter panel show what is due next week', ['Scope', 'Fix'])).toBe('Scope');
    });

    it('gives a Dutch wording of a known ask the known label', async () => {
      expect(await labelled('schrijf een mail:', 'Theeset kopen voor kerst oma', ['Scope', 'Write mail'])).toBe('Write mail');
    });

    it('gives an ask no label covers a new one', async () => {
      const label = await labelled('look into why', 'The login takes 20 seconds at the Ghent clinic', ['Scope', 'Fix']);

      expect(['Scope', 'Fix']).not.toContain(label);
      expect(label).toMatch(/^Investigat/i);
    });
  });
});
