export function element<Tag extends keyof HTMLElementTagNameMap>(
  root: ParentNode,
  selector: Tag,
): HTMLElementTagNameMap[Tag];
export function element<Node extends Element = HTMLElement>(root: ParentNode, selector: string): Node;
export function element(root: ParentNode, selector: string) {
  const found = root.querySelector(selector);
  if (!found) throw new Error(`Missing ${selector}`);
  return found;
}
