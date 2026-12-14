// Talking is not asking. Someone sharing their day wants a person to answer, not a report; someone
// asking for work who is also upset wants both. Read locally, so it costs no time.
export type Tone = 'crisis' | 'talk' | 'upset';

const CRISIS = /\b(suicid\w*|kill(ing)? myself|end(ing)? my (own )?life|want(ed)? to die|wanna die|self[- ]?harm|hurt(ing)? myself|cut(ting)? myself|no reason to (live|be alive))\b/i;
const FEELING =
  /\b(sad|lonely|alone|depress\w*|anxious|anxiety|stress\w*|tired|exhausted|drained|burn(t|ed)? ?out|frustrat\w*|angry|furious|annoyed|upset|worried|scared|afraid|nervous|overwhelmed|hopeless|useless|cry(ing)?|cried|hurt|heartbroken|broke ?up|fail(ed|ing)|rejected|bored|happy|excited|proud|thrilled|relieved|i feel|feeling|fed up|so done|can'?t (do this|take it|cope)|miss (him|her|them|you|my))\b/i;
// Anything that asks for work or facts: then it is a request, however it is worded.
const TASK =
  /\b(make|create|build|write|draft|design|generate|code|fix|solve|calculate|explain|define|summari[sz]e|translate|find|search|send|schedule|remind|open|run|save|install|download|check|list|show|convert|plan|help me (with|to|make|write|study)|give me|tell me (about|how|what|why)|how (do|can|to|does)|what (is|are|does)|pdf|ppt|deck|slides|document|website|app|game|file|code|error|bug|exam date|deadline|whatsapp|e-?mail|calendar|notes?|change|add|remove|delete|replace|colou?rs?|theme|slides?|page|section|background|font|bigger|smaller|better|improve|redo|\d{1,2}\/10|(this|that|it)('s| is)? (so )?(bad|boring|ugly|mid|trash|not good))\b/i;
const OPENING =
  /^\W*(i\b|i'?m\b|i'?ve\b|im\b|my\b|today\b|yesterday\b|honestly\b|bro\b|dude\b|man\b|omg\b|lol\b|haha\b|ugh\b|yeah\b|yep\b|nah\b|hmm+\b|so\b|we\b|you know\b|guess what\b|how are you|how'?s (it|your|you)|what'?s up|do you (think|like|feel)|are you|hi+\b|hello\b|hey+\b|good (morning|night|evening|afternoon))/i;

export function readTone(request: string, before = ''): Tone | undefined {
  const text = request.trim();
  if (!text || text.includes('<untrusted_content')) return undefined;
  if (CRISIS.test(text)) return 'crisis';
  if (text.length > 600) return undefined;
  if (TASK.test(text)) return FEELING.test(text) ? 'upset' : undefined;
  if (FEELING.test(text) || OPENING.test(text)) return 'talk';
  // The next line of a heart-to-heart is still that conversation.
  const was = before ? readTone(before) : undefined;
  return (was === 'talk' || was === 'crisis') && text.length <= 120 && !text.endsWith('?') ? 'talk' : undefined;
}

export const TONE_RULES: Record<Tone, string> = {
  talk: `\n\nThis message is conversation, not a request for information. Reply as a thoughtful friend would: in a few natural sentences, in their register, with no headings, lists, research, "Also worth knowing" or unasked advice. First notice how they seem to feel and respond to that specifically, without repeating their words back. Then at most one real question, or one small useful thought if they want one.`,
  upset: `\n\nThey are asking for something and also seem to be feeling it. Open with one honest, specific sentence that acknowledges how they are (no speech, no flattery), then do the work fully and make it as easy to use as possible.`,
  crisis: `\n\nThey may be at risk of harming themselves. Above everything else, reply warmly, plainly and without judgement: say you are glad they told you, ask directly whether they are safe right now, and encourage them to contact someone today: a person they trust, or a helpline (India: Tele-MANAS 14416; US and Canada: 988; elsewhere the local emergency number). Keep it short and human. No lists of tips, no lecture, and never give any method or detail that could cause harm.`,
};
