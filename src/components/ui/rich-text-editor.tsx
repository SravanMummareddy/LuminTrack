"use client";

import { useEditor, EditorContent, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Bold, Italic, Heading2, List, ListOrdered, Link as LinkIcon } from "lucide-react";

/** Escape legacy plain text so it loads into the editor as paragraphs. */
function toHtml(v: string) {
  if (!v || /^\s*<[a-z]/i.test(v)) return v;
  const esc = v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return esc
    .split(/\n{2,}/)
    .map((p) => `<p>${p.replace(/\n/g, "<br>")}</p>`)
    .join("");
}

function Tool({ on, active, label, children }: { on: () => void; active: boolean; label: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onMouseDown={(e) => e.preventDefault()}
      onClick={on}
      aria-label={label}
      aria-pressed={active}
      title={label}
      className={`rounded p-1.5 ${active ? "bg-indigo-100 text-indigo-700" : "text-slate-600 hover:bg-slate-100"}`}
    >
      {children}
    </button>
  );
}

function Toolbar({ editor }: { editor: Editor }) {
  const c = () => editor.chain().focus();
  function link() {
    const prev = editor.getAttributes("link").href as string | undefined;
    const url = window.prompt("Link URL (leave empty to remove)", prev ?? "https://");
    if (url === null) return;
    if (url === "") c().unsetLink().run();
    else c().extendMarkRange("link").setLink({ href: url }).run();
  }
  return (
    <div className="flex flex-wrap gap-0.5 border-b border-slate-200 px-1.5 py-1">
      <Tool label="Bold" active={editor.isActive("bold")} on={() => c().toggleBold().run()}><Bold className="h-4 w-4" /></Tool>
      <Tool label="Italic" active={editor.isActive("italic")} on={() => c().toggleItalic().run()}><Italic className="h-4 w-4" /></Tool>
      <Tool label="Heading" active={editor.isActive("heading", { level: 3 })} on={() => c().toggleHeading({ level: 3 }).run()}><Heading2 className="h-4 w-4" /></Tool>
      <Tool label="Bullet list" active={editor.isActive("bulletList")} on={() => c().toggleBulletList().run()}><List className="h-4 w-4" /></Tool>
      <Tool label="Numbered list" active={editor.isActive("orderedList")} on={() => c().toggleOrderedList().run()}><ListOrdered className="h-4 w-4" /></Tool>
      <Tool label="Link" active={editor.isActive("link")} on={link}><LinkIcon className="h-4 w-4" /></Tool>
    </div>
  );
}

/**
 * Rich-text job description (TipTap). Posts HTML through a hidden input named
 * `name`; the value is sanitized whenever it's rendered. Pasting from an email
 * or Word keeps bold / lists / headings.
 */
export function RichTextEditor({
  id,
  name,
  value,
  onChange,
}: {
  id: string;
  name: string;
  value: string;
  onChange: (html: string) => void;
}) {
  const editor = useEditor({
    extensions: [StarterKit.configure({ heading: { levels: [2, 3, 4] }, link: { openOnClick: false } })],
    content: toHtml(value),
    immediatelyRender: false, // SSR: render on the client only (no hydration mismatch)
    editorProps: {
      attributes: {
        id,
        "aria-label": "Job description",
        class: "rich-text min-h-32 px-3 py-2 text-sm outline-none",
      },
    },
    onUpdate: ({ editor }) => onChange(editor.isEmpty ? "" : editor.getHTML()),
  });

  return (
    <div className="rounded-md border border-slate-300 bg-white focus-within:border-indigo-500 focus-within:ring-1 focus-within:ring-indigo-500">
      {editor && <Toolbar editor={editor} />}
      <EditorContent editor={editor} />
      <input type="hidden" name={name} value={value} />
    </div>
  );
}
