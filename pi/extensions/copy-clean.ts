import { copyToClipboard, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

export function selectQuote(markdown: string, prefix = ""): string | undefined {
  const quotes: string[] = [];
  let lines: string[] = [];
  let fence: string | undefined;

  const flush = () => {
    const quote = lines.join("\n").trim();
    if (quote) quotes.push(quote);
    lines = [];
  };

  for (const line of markdown.split(/\r?\n/)) {
    if (fence) {
      const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (closing?.startsWith(fence)) fence = undefined;
      continue;
    }

    const quote = /^ {0,3}>[ \t]?(.*)$/.exec(line);
    if (quote) {
      lines.push(quote[1]);
    } else {
      flush();
      fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    }
  }
  flush();

  const query = prefix.trim().toLowerCase();
  return quotes.findLast((quote) => quote.replace(/\s+/g, " ").toLowerCase().startsWith(query));
}

export default function (pi: ExtensionAPI) {
  pi.registerCommand("copy-clean", {
    description: "Copy the last block quote in the latest reply, or match a quote by its opening text",
    handler: async (args, ctx) => {
      const entries = ctx.sessionManager.getBranch();
      const entry = entries.findLast((item) =>
        item.type === "message" && item.message.role === "assistant" &&
        item.message.content.some((part) => part.type === "text" && part.text.trim()),
      );
      const reply = entry?.type === "message" && entry.message.role === "assistant"
        ? entry.message.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n\n")
        : "";
      const quote = selectQuote(reply, args);
      if (!quote) {
        ctx.ui.notify(args.trim() ? "No quote starts with that text in the latest reply" : "No block quote in the latest reply", "warning");
        return;
      }

      try {
        await copyToClipboard(quote);
        ctx.ui.notify("Quote copied to the clipboard", "info");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`Could not copy the quote: ${message}`, "error");
      }
    },
  });
}
