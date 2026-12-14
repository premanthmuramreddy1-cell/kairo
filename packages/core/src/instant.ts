// Sums and the clock are answered on this computer: no model, no waiting, no chance of a wrong digit.
import { calculateTool } from './tools/calc.js';
import type { ToolContext } from './tools/types.js';

const ASK = /^\s*(?:what(?:'s| is)|calculate|compute|solve|evaluate)\s+/i;
const TIME = /^\s*(?:what(?:'s| is) )?(?:the )?time(?: is it)?(?: now)?\s*\??$|^\s*what time is it(?: now)?\s*\??$/i;
const DATE = /^\s*(?:what(?:'s| is) )?(?:the )?(?:today'?s date|date today|day today)\s*\??$|^\s*what(?:'s| is) (?:the )?(?:date|day)(?: today| is it)?\s*\??$/i;

export async function instantAnswer(request: string, now = new Date()): Promise<string | undefined> {
  if (request.length > 120) return undefined;
  if (TIME.test(request)) return `It is **${now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}**.`;
  if (DATE.test(request)) return `Today is **${now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}**.`;
  const sum = request.replace(ASK, '').replace(/[\s=?]+$/, '').trim();
  if (!/^(?:[\d\s+\-*/^().,%!×÷√]|of|sqrt|pi)+$/i.test(sum)) return undefined;
  // "24/7", "10-12" and dates are not sums unless they are asked as one.
  const clearly = /[*×÷^√!+]|%\s*of|sqrt/i.test(sum) || ASK.test(request) || /=\s*\??\s*$/.test(request);
  if (!clearly || !/\d\s*(?:[-+*/^×÷]|%\s*of)\s*[\d(√]|\d\s*!|(?:√|sqrt)\s*\(?\s*\d/i.test(sum) || /\d+[/-]\d+[/-]\d+/.test(sum)) return undefined;
  const { content } = await calculateTool.run({ expression: sum }, {} as ToolContext);
  // The calculator answers "sum = value", or "sum → why it has none".
  // A fraction comes with its decimal after it: the last part is the one people read.
  const [, ...parts] = content.split(' = ');
  const value = parts.at(-1);
  return value ? `**${value}**\n\n${sum} = ${parts.join(' = ')}` : content.replace(' → ', ': ') + '.';
}
