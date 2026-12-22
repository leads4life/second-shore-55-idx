import type { ReactNode } from 'react';

// Same marks as lib/blog-markup.js, so React takes over the static
// article without changing it. Change both together.
const INLINE = /\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\((\/[^\s)]*|https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"]+)/g;
type Block = { type: 'h2' | 'p'; text: string } | { type: 'ul' | 'ol'; items: string[] };

function parseBlog(body: string): Block[] {
  const out: Block[] = [];
  for (const raw of body.replace(/\r\n/g, '\n').split(/\n\s*\n/)) {
    let lines = raw.split('\n').map((x) => x.trim()).filter(Boolean);
    while (lines.length && lines[0].startsWith('## ')) {
      out.push({ type: 'h2', text: lines[0].slice(3).trim() });
      lines = lines.slice(1);
    }
    let run: Block | null = null;
    for (const line of lines) {
      const type = line.startsWith('- ') ? 'ul' : /^\d+\. /.test(line) ? 'ol' : 'p';
      if (type === 'p') {
        if (run && run.type === 'p') run.text += ' ' + line;
        else { run = { type: 'p', text: line }; out.push(run); }
      } else {
        const text = line.replace(/^(- |\d+\. )/, '');
        if (run && run.type === type) (run as { items: string[] }).items.push(text);
        else { run = { type, items: [text] }; out.push(run); }
      }
    }
  }
  return out;
}

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    const i = m.index ?? 0;
    if (i > at) out.push(text.slice(at, i));
    at = i + m[0].length;
    if (m[1]) out.push(<strong key={i}>{m[1]}</strong>);
    else if (m[3]) out.push(m[3].startsWith('/') ? <a key={i} href={m[3]}>{m[2]}</a> : <a key={i} href={m[3]} target="_blank" rel="noreferrer">{m[2]}</a>);
    else {
      const url = m[4].replace(/[.,;:!?)]+$/, '');
      out.push(<a key={i} href={url} target="_blank" rel="noreferrer">{url}</a>, m[4].slice(url.length));
    }
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

export function BlogBody({ body }: { body: string }) {
  return <div className="blogBody">{parseBlog(body).map((b, i) => {
    if (!('items' in b)) return b.type === 'h2' ? <h2 key={i}>{inline(b.text)}</h2> : <p key={i}>{inline(b.text)}</p>;
    const items = b.items.map((x, j) => <li key={j}>{inline(x)}</li>);
    return b.type === 'ul' ? <ul key={i}>{items}</ul> : <ol key={i}>{items}</ol>;
  })}</div>;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// "2026-12-22" reads as December 22, 2026. Built from the text itself, so
// no time zone can move it to the day before.
export function longDate(d?: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || '');
  return m && MONTHS[+m[2] - 1] ? `${MONTHS[+m[2] - 1]} ${+m[3]}, ${m[1]}` : d || '';
}
