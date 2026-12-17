import { Fragment, type ReactNode } from "react";

/** Tiny, safe markdown for Ava's replies: paragraphs, lists, **bold**, `code`, [links](https://…) and bare URLs. */
const LIST = /^\s*([-*•]|\d+[.)])\s+/;

export function Markdown({ text }: { text: string }) {
  // split into blocks of consecutive list lines or consecutive plain lines
  const blocks: { list: boolean; ordered: boolean; lines: string[] }[] = [];
  for (const raw of text.replace(/\r/g, "").split("\n")) {
    if (!raw.trim()) {
      blocks.push({ list: false, ordered: false, lines: [] });
      continue;
    }
    const isList = LIST.test(raw);
    const last = blocks[blocks.length - 1];
    if (last && last.lines.length && last.list === isList) last.lines.push(raw);
    else blocks.push({ list: isList, ordered: isList && /^\s*\d/.test(raw), lines: [raw] });
  }
  return (
    <>
      {blocks
        .filter((b) => b.lines.length)
        .map((b, i) => {
          if (b.list) {
            const items = b.lines.map((l, j) => <li key={j}>{inline(l.replace(LIST, ""))}</li>);
            return b.ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>;
          }
          return (
            <p key={i} className={b.lines.length === 1 && /^#{1,4}\s/.test(b.lines[0]) ? "md-h" : undefined}>
              {b.lines.map((l, j) => (
                <Fragment key={j}>
                  {j > 0 && <br />}
                  {inline(l.replace(/^#{1,4}\s/, ""))}
                </Fragment>
              ))}
            </p>
          );
        })}
    </>
  );
}

const TOKEN = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\)|https?:\/\/[^\s)]+)/g;

function inline(s: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  TOKEN.lastIndex = 0;
  while ((m = TOKEN.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index));
    const t = m[0];
    if (t.startsWith("**")) out.push(<strong key={k++}>{t.slice(2, -2)}</strong>);
    else if (t.startsWith("`")) out.push(<code key={k++}>{t.slice(1, -1)}</code>);
    else if (t.startsWith("[")) {
      const mm = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(t)!;
      out.push(
        <a key={k++} href={mm[2]} target="_blank" rel="noreferrer">
          {mm[1]}
        </a>,
      );
    } else {
      const url = t.replace(/[.,;:]+$/, "");
      out.push(
        <a key={k++} href={url} target="_blank" rel="noreferrer">
          {url}
        </a>,
      );
      if (url.length < t.length) out.push(t.slice(url.length));
    }
    last = m.index + t.length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}
