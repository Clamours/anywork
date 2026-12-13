import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import type { OfficeSelectionPayload } from "./office/officeEditBridge";
import "~/index.css";

// Vite serves the worker module through its transform with an inline source map (6.8 MB for
// a 1.3 MB file), which dominated this test under CPU contention. A blob of the raw file is the
// same code without the dev-server cost.
vi.mock(import("pdfjs-dist/build/pdf.worker.min.mjs?url"), async () => {
  const { default: source } = await import("pdfjs-dist/build/pdf.worker.min.mjs?raw");
  return {
    default: URL.createObjectURL(new Blob([source], { type: "text/javascript" })),
  };
});

// Holds one page's Find text until the test opens it, so a scan can be observed mid-flight.
const findGate = vi.hoisted(() => ({ page: 0, open: () => {}, opened: Promise.resolve() }));
function setup(page: number) {
  findGate.page = page;
  findGate.opened = new Promise((resolve) => (findGate.open = resolve));
}
vi.mock(import("./pdfDocument"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    openPdf: (bytes) => {
      const task = actual.openPdf(bytes);
      const promise = task.promise.then((document) => {
        const getPage = document.getPage.bind(document);
        document.getPage = async (number) => {
          const page = await getPage(number);
          const getTextContent = page.getTextContent.bind(page);
          page.getTextContent = async (params) => {
            if (number === findGate.page) await findGate.opened;
            return getTextContent(params);
          };
          return page;
        };
        return document;
      });
      return Object.defineProperty(task, "promise", { value: promise });
    },
  };
});

import PdfViewer from "./PdfViewer";

// Page 1 is a short banner whose title is drawn in two runs with a font change, so pdf.js
// splits it into two text spans. Page 2 is a letter page rotated a quarter turn.
function testPdf(
  pages = [
    {
      box: "0 0 612 140",
      rotate: 0,
      text: "BT /F1 24 Tf 30 70 Td (Quarter) Tj /F2 24 Tf (ly outlook) Tj ET",
    },
    { box: "0 0 612 792", rotate: 90, text: "BT /F1 24 Tf 30 700 Td (Budget and risks) Tj ET" },
  ],
) {
  const fonts = 3 + pages.length * 2;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, index) => `${3 + index * 2} 0 R`).join(" ")}] >>`,
    ...pages.flatMap(({ box, rotate, text }, index) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [${box}] /Rotate ${rotate} /Resources << /Font << /F1 ${fonts} 0 R /F2 ${fonts + 1} 0 R >> >> /Contents ${4 + index * 2} 0 R >>`,
      `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    ]),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
  ];
  let source = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(source.length);
    source += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = source.length;
  source += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new Blob([source], { type: "application/pdf" });
}

it("fits the width, then finds split and rotated text and jumps to its page", async () => {
  const url = URL.createObjectURL(testPdf());
  try {
    const container = document.createElement("div");
    container.style.cssText = "display:flex;width:500px;height:600px";
    await using screen = await render(<PdfViewer src={url} title="Planning PDF" />, {
      container,
    });
    // The milestone is pdf.js booting its worker and parsing the document, not a frame count.
    await expect.element(screen.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
    const region = screen.container.querySelector<HTMLElement>('[role="region"]')!;
    // Fit width follows the measured viewport, which settles once the scrollbar appears.
    await vi.waitFor(() => {
      const canvas = region.querySelector('canvas[aria-label="Page 1"]')!;
      expect(canvas.getBoundingClientRect().width).toBe(region.clientWidth - 32);
      expect(region.scrollWidth).toBe(region.clientWidth);
    });

    const find = screen.getByRole("searchbox", { name: "Find in PDF" });
    await find.fill("quarterly outlook");
    await expect.element(screen.getByRole("status")).toHaveTextContent("1/1");
    await vi.waitFor(() =>
      expect(
        Array.from(region.querySelectorAll(".pdf-find-match"), (span) => span.textContent),
      ).toEqual(["Quarter", "ly outlook"]),
    );

    await find.fill("budget");
    await expect.element(screen.getByText("2 / 2 pages")).toBeVisible();
    await expect.element(screen.getByRole("status")).toHaveTextContent("1/1");
    const rotated = await vi.waitFor(() => {
      const span = Array.from(region.querySelectorAll("[data-pdf-text-layer] span")).find(
        (node) => node.textContent === "Budget and risks",
      );
      expect(span).toBeDefined();
      return span!;
    });
    // The rotated page's text runs top to bottom inside the page, so a selection lands on it.
    const textBounds = rotated.getBoundingClientRect();
    const pageBounds = rotated.closest("[data-pdf-text-layer]")!.getBoundingClientRect();
    expect(textBounds.height).toBeGreaterThan(textBounds.width);
    expect(textBounds.width).toBeGreaterThan(0);
    expect(textBounds.left).toBeGreaterThanOrEqual(pageBounds.left - 1);
    expect(textBounds.top).toBeGreaterThanOrEqual(pageBounds.top - 1);
    expect(textBounds.right).toBeLessThanOrEqual(pageBounds.right + 1);
    expect(textBounds.bottom).toBeLessThanOrEqual(pageBounds.bottom + 1);
    expect(getComputedStyle(rotated).userSelect).toBe("text");
    const range = document.createRange();
    range.selectNodeContents(rotated);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(selection.toString()).toBe("Budget and risks");
    selection.removeAllRanges();

    await find.fill(" ");
    await expect.element(screen.getByRole("status")).toHaveTextContent("0/0");
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("keeps the painted page while its width changes, then repaints it without a blank frame", async () => {
  const url = URL.createObjectURL(testPdf());
  try {
    const container = document.createElement("div");
    container.style.cssText = "display:flex;width:500px;height:600px";
    await using screen = await render(<PdfViewer src={url} title="Resized PDF" />, { container });
    await expect.element(screen.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
    const region = screen.container.querySelector<HTMLElement>('[role="region"]')!;
    const canvas = region.querySelector<HTMLCanvasElement>('canvas[aria-label="Page 1"]')!;
    const bitmapWidth = () =>
      Math.ceil((region.clientWidth - 32) * Math.min(2, window.devicePixelRatio));
    await vi.waitFor(() => expect(canvas.width).toBe(bitmapWidth()));
    const painted = canvas.width;

    // A canvas loses its pixels when its bitmap is resized, so read them as soon as that happens.
    const repainted = new Promise<number[]>((resolve) =>
      new MutationObserver(() =>
        resolve(Array.from(canvas.getContext("2d")!.getImageData(0, 0, 1, 1).data)),
      ).observe(canvas, { attributeFilter: ["width"] }),
    );
    const resized = new Promise((resolve) => new ResizeObserver(resolve).observe(container));
    container.style.width = "400px";
    await resized;
    expect(canvas.getBoundingClientRect().width).toBe(region.clientWidth - 32);
    expect(canvas.width).toBe(painted);

    expect(await repainted).toEqual([255, 255, 255, 255]);
    expect(canvas.width).toBe(bitmapWidth());
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("jumps to the first hit while still counting and keeps later manual navigation", async () => {
  setup(4);
  const page = (text: string) => ({
    box: "0 0 612 792",
    rotate: 0,
    text: `BT /F1 24 Tf 30 700 Td (${text}) Tj ET`,
  });
  const url = URL.createObjectURL(
    testPdf([page("Intro"), page("Needle one"), page("Needle two"), page("Closing")]),
  );
  try {
    await using screen = await render(
      <div className="flex h-[300px] w-[320px]">
        <PdfViewer src={url} title="Searched PDF" />
      </div>,
    );
    await expect.element(screen.getByText("1 / 4 pages")).toBeVisible();
    await screen.getByRole("searchbox", { name: "Find in PDF" }).fill("needle");
    await expect.element(screen.getByText("2 / 4 pages")).toBeVisible();
    await expect.element(screen.getByRole("status")).toHaveTextContent("Searching…");

    await screen.getByRole("button", { name: "Next page", exact: true }).click();
    await expect.element(screen.getByText("3 / 4 pages")).toBeVisible();
    findGate.open();
    await expect.element(screen.getByRole("status")).toHaveTextContent("1/2");
    await expect.element(screen.getByText("3 / 4 pages")).toBeVisible();
  } finally {
    findGate.open();
    URL.revokeObjectURL(url);
  }
});

it("restores page, within-page offset and zoom after a remount", async () => {
  const url = URL.createObjectURL(testPdf());
  const viewer = (mount: number, positionKey: string) => (
    <div className="flex h-[300px] w-[320px]">
      <PdfViewer key={mount} src={url} title="Restored PDF" positionKey={positionKey} />
    </div>
  );
  try {
    await using screen = await render(viewer(1, "restore:a"));
    await expect.element(screen.getByText("1 / 2 pages")).toBeVisible();
    await screen.getByRole("button", { name: "Zoom in", exact: true }).click();
    await screen.getByRole("button", { name: "Next page", exact: true }).click();
    await expect.element(screen.getByText("2 / 2 pages")).toBeVisible();
    const region = () => screen.getByRole("region", { name: "Restored PDF" }).element();
    const top = region().scrollTop + 40;
    const scrolled = new Promise((resolve) =>
      region().addEventListener("scroll", resolve, { once: true }),
    );
    region().scrollTop = top;
    await scrolled;
    await vi.waitFor(() => expect(region().scrollTop).toBeCloseTo(top, 0));
    const zoom = screen.container.textContent!.match(/\d+%/)![0];

    await screen.rerender(viewer(2, "restore:a"));
    await expect.element(screen.getByText("2 / 2 pages")).toBeVisible();
    await vi.waitFor(() => expect(region().scrollTop).toBeCloseTo(top, 0));
    await vi.waitFor(() => expect(screen.container.textContent).toContain(zoom));

    await screen.getByRole("button", { name: "Fit width", exact: true }).click();
    await vi.waitFor(() => {
      const canvas = region().querySelector("canvas")!;
      expect(canvas.getBoundingClientRect().width).toBe(region().clientWidth - 32);
    });
    const fitTop = region().scrollTop;
    await screen.rerender(viewer(3, "restore:a"));
    await expect.element(screen.getByText("2 / 2 pages")).toBeVisible();
    await vi.waitFor(() => {
      expect(region().querySelector("canvas")!.getBoundingClientRect().width).toBe(
        region().clientWidth - 32,
      );
      expect(region().scrollTop).toBeCloseTo(fitTop, 0);
    });

    await screen.rerender(viewer(4, "restore:b"));
    await expect.element(screen.getByText("1 / 2 pages")).toBeVisible();
    await expect.element(screen.getByText("Fit width")).toBeVisible();
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("uses Word-style text selection edit requests with staged review queue instead of free region select", async () => {
  const onSendSelectionToChat = vi.fn<(payload: OfficeSelectionPayload) => void>();
  const url = URL.createObjectURL(testPdf());
  try {
    const container = document.createElement("div");
    container.style.cssText = "display:flex;width:640px;height:600px";
    await using screen = await render(
      <PdfViewer
        src={url}
        title="docs/planning.pdf"
        filePath="docs/planning.pdf"
        onSendSelectionToChat={onSendSelectionToChat}
      />,
      { container },
    );

    await expect.element(screen.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
    // Free region select toolbar toggle is removed in favor of direct text selection.
    expect(screen.container.textContent).not.toContain("Free region select");

    const region = screen.container.querySelector<HTMLElement>('[role="region"]')!;
    const [firstSpan, secondSpan] = await vi.waitFor(() => {
      const spans = Array.from(region.querySelectorAll<HTMLElement>("[data-pdf-text-layer] span"));
      const quarter = spans.find((node) => node.textContent === "Quarter");
      const outlook = spans.find((node) => node.textContent === "ly outlook");
      expect(quarter).toBeDefined();
      expect(outlook).toBeDefined();
      return [quarter!, outlook!] as const;
    });

    const selectRange = (startEl: Node, endEl: Node) => {
      const range = document.createRange();
      range.setStart(startEl, 0);
      range.setEnd(endEl, endEl.childNodes.length);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    };

    // Select across split spans on Page 1 -> floating "Request changes" pill appears.
    selectRange(firstSpan, secondSpan);
    const trigger = screen.getByTestId("office-selection-edit-trigger");
    await expect.element(trigger).toBeVisible();

    // Expanding into the input preserves the selection highlight even when native focus moves.
    await userEvent.click(trigger);
    const input = screen.getByTestId("office-selection-edit-input");
    await expect.element(input).toBeVisible();
    await vi.waitFor(() => {
      expect(
        screen.container.querySelectorAll('[data-testid="pdf-active-selection-highlight"]'),
      ).toHaveLength(1);
    });

    // Pressing Enter stages the request into the bottom queue dock and pins a dashed highlight.
    await userEvent.type(input, "Clarify Q3 target metrics{Enter}");
    expect(onSendSelectionToChat).not.toHaveBeenCalled();
    await expect.element(screen.getByTestId("office-edit-queue-dock")).toBeVisible();
    await expect
      .element(screen.getByTestId("office-edit-queue-toggle"))
      .toHaveTextContent("1 change request");
    await vi.waitFor(() => {
      expect(
        screen.container.querySelectorAll('[data-testid="pdf-staged-highlight"]'),
      ).toHaveLength(1);
      expect(screen.container.querySelector('[data-testid="pdf-staged-badge"]')?.textContent).toBe(
        "1",
      );
    });

    // Navigate to rotated Page 2, select text, and stage a second edit request.
    await screen.getByRole("button", { name: "Next page", exact: true }).click();
    await expect.element(screen.getByText("2 / 2 pages")).toBeVisible();
    const rotatedSpan = await vi.waitFor(() => {
      const span = Array.from(
        region.querySelectorAll<HTMLElement>("[data-pdf-text-layer] span"),
      ).find((node) => node.textContent === "Budget and risks");
      expect(span).toBeDefined();
      return span!;
    });
    selectRange(rotatedSpan, rotatedSpan);
    await expect.element(screen.getByTestId("office-selection-edit-trigger")).toBeVisible();
    await userEvent.click(screen.getByTestId("office-selection-edit-trigger"));
    await userEvent.type(
      screen.getByTestId("office-selection-edit-input"),
      "Add contingency reserve breakdown{Enter}",
    );

    await expect
      .element(screen.getByTestId("office-edit-queue-toggle"))
      .toHaveTextContent("2 change requests");

    // Clicking the first staged item in the queue popover navigates back to Page 1.
    await userEvent.click(screen.getByTestId("office-edit-queue-toggle"));
    await expect.element(screen.getByTestId("office-edit-queue-popover")).toBeVisible();
    const firstQueueItem = screen.container.querySelector<HTMLButtonElement>(
      '[data-testid="office-edit-queue-item"] button',
    )!;
    await userEvent.click(firstQueueItem);
    await expect.element(screen.getByText("1 / 2 pages")).toBeVisible();

    // Sending dispatches both structured review comments with autoSend: true and clears the queue.
    await userEvent.click(screen.getByTestId("office-edit-queue-send"));
    expect(onSendSelectionToChat).toHaveBeenCalledTimes(1);
    const payload = onSendSelectionToChat.mock.calls[0]![0];
    expect(payload.autoSend).toBe(true);
    expect(payload.reviewComments).toHaveLength(2);
    expect(payload.reviewComments![0]).toEqual(
      expect.objectContaining({
        sectionId: "office:pdf:docs/planning.pdf",
        sectionTitle: "Document edit request",
        filePath: "docs/planning.pdf",
        rangeLabel: "Page 1",
        text: "Clarify Q3 target metrics",
        diff: "Quarterly outlook",
        fenceLanguage: "text",
      }),
    );
    expect(payload.reviewComments![1]).toEqual(
      expect.objectContaining({
        sectionId: "office:pdf:docs/planning.pdf",
        sectionTitle: "Document edit request",
        filePath: "docs/planning.pdf",
        rangeLabel: "Page 2",
        text: "Add contingency reserve breakdown",
        diff: "Budget and risks",
        fenceLanguage: "text",
      }),
    );
    await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-testid="office-edit-queue-dock"]')).toBeNull();
      expect(screen.container.querySelector('[data-testid="pdf-staged-highlight"]')).toBeNull();
    });

    // Cmd/Ctrl+Enter inside the floating input sends immediately without staging.
    selectRange(firstSpan, secondSpan);
    await userEvent.click(screen.getByTestId("office-selection-edit-trigger"));
    const immediateInput = screen.getByTestId("office-selection-edit-input");
    await userEvent.type(immediateInput, "Rewrite heading");
    (immediateInput.element() as HTMLInputElement).dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await vi.waitFor(() => expect(onSendSelectionToChat).toHaveBeenCalledTimes(2));
    expect(onSendSelectionToChat.mock.calls[1]![0]).toEqual(
      expect.objectContaining({
        autoSend: true,
        reviewComments: [
          expect.objectContaining({
            filePath: "docs/planning.pdf",
            rangeLabel: "Page 1",
            text: "Rewrite heading",
          }),
        ],
      }),
    );
  } finally {
    window.getSelection()?.removeAllRanges();
    URL.revokeObjectURL(url);
  }
});
