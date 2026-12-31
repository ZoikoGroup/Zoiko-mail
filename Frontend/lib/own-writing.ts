import { getHTMLFromFragment } from "@tiptap/core";
import { DOMParser as SchemaParser, Fragment, type Node as EditorNode, type Schema } from "@tiptap/pm/model";
import { isQuoteHeading } from "./mail-quote";

/**
 * What Alet and Sketch work on in the composer: the part of the email its
 * writer typed. The signature, and the original quoted in a draft
 * that was saved and reopened, are other text in the same editor. They are
 * neither sent nor replaced.
 */
export interface OwnWriting {
  /** The email as it was read, to tell whether it has changed since. */
  doc: EditorNode;
  /** Where the writing starts and ends in it. */
  from: number;
  to: number;
  content: Fragment;
  /** What follows it and stays as it is. */
  signature: boolean;
  quote: boolean;
}

/** Its `content` is empty when nothing has been written yet; `from` is then where writing goes. */
export function ownWriting(doc: EditorNode): OwnWriting {
  const blocks: EditorNode[] = [];
  doc.forEach((block) => blocks.push(block));
  const isEmpty = (block: EditorNode) => !block.textContent.trim();
  const firstLine = (block: EditorNode) =>
    block.type.name === "paragraph" ? block.textBetween(0, block.content.size, "\n", "\n").split("\n")[0].trim() : "";

  const quoteAt = blocks.findIndex((block, i) => {
    const line = firstLine(block);
    if (!isQuoteHeading(line)) return false;
    // "On Monday Sam wrote:" can also be the writer's own sentence. It heads a
    // quote when a quote is what comes next.
    return !/wrote:$/i.test(line) || blocks.slice(i + 1).find((next) => !isEmpty(next))?.type.name === "blockquote";
  });
  let end = quoteAt === -1 ? blocks.length : quoteAt;
  // The composer puts "--" above the signature. The last one, as the writer may have used it as a divider.
  const signatureAt = blocks.slice(0, end).map(firstLine).lastIndexOf("--");
  if (signatureAt !== -1) end = signatureAt;

  let start = 0;
  while (start < end && isEmpty(blocks[start])) start += 1;
  // Nothing written: the empty lines above the signature are the place for it.
  if (start === end) start = 0;
  else while (isEmpty(blocks[end - 1])) end -= 1;

  const sizeOf = (part: EditorNode[]) => part.reduce((size, block) => size + block.nodeSize, 0);
  const from = sizeOf(blocks.slice(0, start));
  const to = from + sizeOf(blocks.slice(start, end));
  const written = blocks.slice(start, end).some((block) => !isEmpty(block));
  return {
    doc,
    from,
    to,
    content: written ? doc.slice(from, to).content : Fragment.empty,
    signature: signatureAt !== -1,
    quote: quoteAt !== -1,
  };
}

export function htmlOf(content: Fragment, schema: Schema): string {
  return getHTMLFromFragment(content, schema);
}

export function textOf(content: Fragment): string {
  return content.textBetween(0, content.size, "\n\n", "\n");
}

/**
 * HTML from the server as content the editor can hold. The browser's DOMParser
 * builds an inert document (nothing in it runs or loads), and the editor's
 * schema then takes only what an email here can contain.
 */
export function contentOf(html: string, schema: Schema): Fragment {
  return SchemaParser.fromSchema(schema).parse(new DOMParser().parseFromString(html, "text/html").body).content;
}
