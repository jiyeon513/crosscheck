import { Fragment, type ReactNode } from "react";

const dayLabel = new Intl.DateTimeFormat(undefined, { dateStyle: "full" });
const clockLabel = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

export function MessageTime({ at }: { at: number }) {
  const date = new Date(at);
  return <time className="message-time" dateTime={date.toISOString()}>{clockLabel.format(date)}</time>;
}

/** Use the viewer's calendar day, including when midnight falls in the middle of a UTC day. */
export function ChatTimeline<T extends { at: number }>({ items, isMessage, children }: {
  items: readonly T[];
  isMessage?: (item: T) => boolean;
  children: (item: T) => ReactNode;
}) {
  const days = new Map<string, T[]>();
  for (const item of [...items].sort((a, b) => a.at - b.at)) {
    const date = new Date(item.at);
    const day = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
    const group = days.get(day);
    if (group) group.push(item);
    else days.set(day, [item]);
  }
  return [...days].map(([day, entries]) => (
    <Fragment key={day}>
      {(!isMessage || entries.some(isMessage)) && (
        <div className="chat-day-divider"><time dateTime={day}>{dayLabel.format(entries[0].at)}</time></div>
      )}
      {entries.map(children)}
    </Fragment>
  ));
}
