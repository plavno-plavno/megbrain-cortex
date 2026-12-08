"use client";

import CodeMirror from "@uiw/react-codemirror";
import { json, jsonParseLinter } from "@codemirror/lang-json";
import { linter, lintGutter } from "@codemirror/lint";
import { syntaxHighlighting } from "@codemirror/language";
import { editorTheme as theme, jsonHighlight as highlight } from "./editor-theme";

export function JsonEditor({ value, onChange, readOnly, testId }: { value: string; onChange: (v: string) => void; readOnly?: boolean; testId?: string }) {
  return (
    <div className="overflow-hidden rounded-xl border border-input bg-black/40" data-testid={testId}>
      <CodeMirror
        value={value}
        onChange={onChange}
        readOnly={readOnly}
        theme={theme}
        minHeight="320px"
        maxHeight="560px"
        basicSetup={{ foldGutter: true, highlightActiveLine: true, autocompletion: false, searchKeymap: true }}
        extensions={[json(), linter(jsonParseLinter()), lintGutter(), syntaxHighlighting(highlight)]}
      />
    </div>
  );
}
