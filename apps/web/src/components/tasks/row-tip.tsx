export const rowTip = (title: string, lines: string[]) => (
  <>
    <b>{title}</b>
    {lines.map((line) => (
      <span key={line}>{line}</span>
    ))}
  </>
);
