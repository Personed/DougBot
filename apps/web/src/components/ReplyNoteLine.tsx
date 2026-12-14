import { Icon, type IconName } from "@talos/ui";
import "./reply-note-line.css";

/**
 * The server's own word under a reply (a page that hid instructions, material it was made without): one quiet line, its
 * mark in the warning colour, its words wrapped whole. `className` names which note it is.
 */
export function ReplyNoteLine({ icon, line, className }: { icon: IconName; line: string; className: string }) {
  return (
    <p className={`reply-note ac-iconline ${className}`}>
      <Icon name={icon} size={14} />
      <span className="reply-note__t">{line}</span>
    </p>
  );
}
