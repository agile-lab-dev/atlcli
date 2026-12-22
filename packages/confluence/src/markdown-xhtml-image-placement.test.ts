import { describe, expect, test } from "bun:test";
import { markdownToStorage, storageToMarkdown } from "./markdown.js";

describe("void elements are closed, as XML storage requires", () => {
  test.each([
    ["* * *", "<hr />"],
    [":::note\na\n\n---\n:::", "<hr />"],
    ["![a](https://example.com/i.png)", '<img src="https://example.com/i.png" alt="a" />'],
    ["a<br>b", "a<br />b"],
    ["a<BR/>b", "a<br />b"],
    ["a<br></br>b", "a<br />b"],
    ["<hr>", "<hr />"],
    ['<p>x<img src="a>b.png">y</p>', '<img src="a>b.png" />'],
    ["a</br>b", "a<br />b"],
    ["<col-md>x</col-md>", "<col-md>x</col-md>"],
  ])("%j", (markdown, expected) => {
    expect(markdownToStorage(markdown)).toContain(expected);
  });

  test.each(["<!-- <br> -->", "<![CDATA[<br>]]>"])(
    "leaves %j as written",
    (markdown) => {
      expect(markdownToStorage(markdown)).toContain(markdown);
    },
  );
});

describe("image placement survives a round trip", () => {
  const image = (attrs: string) => `<ac:image${attrs}><ri:attachment ri:filename="i.png" /></ac:image>`;

  test("keeps a non-default align and layout", () => {
    const markdown = storageToMarkdown(image(' ac:align="left" ac:layout="align-start" ac:width="760"')).trim();
    expect(markdown).toBe("![](./attachments/i.png){width=760 align=left layout=align-start}");

    const storage = markdownToStorage(markdown.replace("./attachments", "./p.attachments"));
    expect(storage).toContain('ac:align="left" ac:layout="align-start" ac:width="760"');
  });

  test("keeps placement without a size", () => {
    const markdown = storageToMarkdown(image(' ac:layout="wide"')).trim();
    expect(markdown).toBe("![](./attachments/i.png){layout=wide}");
    expect(markdownToStorage(markdown.replace("./attachments", "./p.attachments"))).toContain(
      '<ac:image ac:layout="wide">',
    );
  });

  test("omits Confluence's default", () => {
    expect(storageToMarkdown(image(' ac:align="center" ac:layout="center"')).trim()).toBe("![](./attachments/i.png)");
  });
});

describe("attachment images are converted wherever they appear", () => {
  const storage = '<ac:image ac:align="left"><ri:attachment ri:filename="i.png"/></ac:image>';

  test.each([
    ":::info\n![](./p.attachments/i.png){align=left}\n:::",
    ":::expand T\n![](./p.attachments/i.png){align=left}\n:::",
    ":::note\n:::info\n![](./p.attachments/i.png){align=left}\n:::\n:::",
    "![](./attachments/i.png){align=left}",
  ])("%j", (markdown) => {
    expect(markdownToStorage(markdown)).toContain(storage);
  });

  test.each([
    "`![a](./p.attachments/i.png)`",
    "~~~\n![a](./p.attachments/i.png)\n~~~",
    "````\n```\n![a](./p.attachments/i.png)\n```\n````",
    "text\n\n    ![a](./p.attachments/i.png)",
    "<!-- ![a](./p.attachments/i.png) -->",
    "\\![a](./p.attachments/i.png)",
  ])("leaves %j in a block unconverted", (body) => {
    expect(markdownToStorage(`:::info\n${body}\n:::`)).not.toContain("<ac:image");
  });

  test.each([
    ['![a &amp; b](./p.attachments/i.png)', 'ri:filename="i.png" ac:alt="a &amp; b"'],
    ['![](./p.attachments/x(1).png "T")', 'ri:filename="x(1).png"'],
  ])("reads %j as Markdown does", (image, expected) => {
    expect(markdownToStorage(`:::info\n${image}\n:::`)).toContain(expected);
  });

  test("keeps braces that are not image attributes", () => {
    expect(markdownToStorage(":::info\n![](./p.attachments/i.png){x}\n:::")).toContain("</ac:image>{x}");
  });

  test("restores an image kept as HTML in a table", () => {
    const table = `<table><tbody><tr><td><ul><li>${storage}</li></ul></td></tr></tbody></table>`;
    const result = markdownToStorage(storageToMarkdown(table));
    expect(result).toContain('<ac:image ac:align="left"><ri:attachment ri:filename="i.png"');
    expect(result).not.toContain("<img");
  });
});
