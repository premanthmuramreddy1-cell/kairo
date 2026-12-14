// Entrance animations for a finished slide: everything floats in, one group after another, without a click.
// pptxgenjs cannot write them, so they are added to the slide XML.

type Box = { id: string; x: number; y: number; cx: number; cy: number };

const STEP_MS = 140; // between one group and the next
const LAST_MS = 1_600; // however full the slide, everything has started by now
const DURATION_MS = 550;

function boxes(xml: string, width: number, height: number): Box[] {
  return [...xml.matchAll(/<p:(sp|pic|graphicFrame|cxnSp)>[\s\S]*?<\/p:\1>/g)].flatMap(
    ([shape]) => {
      const id = /<p:cNvPr id="(\d+)"/.exec(shape)?.[1];
      const at = /<a:off x="(-?\d+)" y="(-?\d+)"\s*\/>\s*<a:ext cx="(\d+)" cy="(\d+)"/.exec(shape);
      if (!id || !at) return [];
      const [x, y, cx, cy] = at.slice(1).map(Number);
      // What fills the slide is its background and stays put.
      return cx >= width * 0.9 && cy >= height * 0.9 ? [] : [{ id, x, y, cx, cy }];
    },
  );
}

export function animate(xml: string, width: number, height: number): string {
  // A card and the words drawn on it arrive together: a shape centred on the group's first shape joins it.
  let anchor: Box | undefined;
  let group = -1;
  const moves = boxes(xml, width, height).map((b) => {
    const midX = b.x + b.cx / 2;
    const midY = b.y + b.cy / 2;
    const joins =
      anchor &&
      midX >= anchor.x &&
      midX <= anchor.x + anchor.cx &&
      midY >= anchor.y &&
      midY <= anchor.y + anchor.cy;
    if (!joins) {
      anchor = b;
      group++;
    }
    return { id: b.id, delay: Math.min(group * STEP_MS, LAST_MS) };
  });
  if (!moves.length) return xml;

  let n = 3; // 1 to 3 are the timeline's own nodes
  const slide = (id: string, axis: 'ppt_y', from: string) =>
    `<p:anim calcmode="lin" valueType="num"><p:cBhvr additive="base"><p:cTn id="${++n}" dur="${DURATION_MS}" decel="100000" fill="hold"/><p:tgtEl><p:spTgt spid="${id}"/></p:tgtEl><p:attrNameLst><p:attrName>${axis}</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst><p:tav tm="0"><p:val><p:strVal val="${from}"/></p:val></p:tav><p:tav tm="100000"><p:val><p:strVal val="#${axis}"/></p:val></p:tav></p:tavLst></p:anim>`;
  const effects = moves
    .map(
      ({ id, delay }, i) =>
        `<p:par><p:cTn id="${++n}" presetID="42" presetClass="entr" presetSubtype="0" fill="hold" nodeType="${i ? 'withEffect' : 'afterEffect'}"><p:stCondLst><p:cond delay="${delay}"/></p:stCondLst><p:childTnLst>` +
        `<p:set><p:cBhvr><p:cTn id="${++n}" dur="1" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="${id}"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set>` +
        `<p:animEffect transition="in" filter="fade"><p:cBhvr><p:cTn id="${++n}" dur="${DURATION_MS}"/><p:tgtEl><p:spTgt spid="${id}"/></p:tgtEl></p:cBhvr></p:animEffect>` +
        slide(id, 'ppt_y', '#ppt_y+.06') +
        `</p:childTnLst></p:cTn></p:par>`,
    )
    .join('');
  const timing =
    `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst>` +
    `<p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>` +
    // Starts by itself when the slide appears.
    `<p:par><p:cTn id="3" fill="hold"><p:stCondLst><p:cond delay="indefinite"/><p:cond evt="onBegin" delay="0"><p:tn val="2"/></p:cond></p:stCondLst><p:childTnLst>` +
    `<p:par><p:cTn id="${++n}" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>${effects}</p:childTnLst></p:cTn></p:par>` +
    `</p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn>` +
    `<p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst>` +
    `<p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst>` +
    `</p:seq></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>`;
  // The schema wants timing after the transition.
  return xml.includes('</p:transition>')
    ? xml.replace('</p:transition>', `</p:transition>${timing}`)
    : xml.replace('</p:sld>', `${timing}</p:sld>`);
}
