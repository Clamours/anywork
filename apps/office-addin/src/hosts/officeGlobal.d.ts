/// <reference types="office-js" />
/* Ambient TypeScript declarations for Office.js runtimes (Excel, Word, and PowerPoint).
 * Every interface here is a narrow, test-mockable subset verified against `@types/office-js`
 * by `officeGlobalConformance.test.ts`. Do not add phantom methods or divergent return types. */

export interface OfficeTheme {
  readonly bodyBackgroundColor?: string;
  readonly bodyForegroundColor?: string;
  readonly controlBackgroundColor?: string;
  readonly controlForegroundColor?: string;
}

export interface OfficeRequirementSetSupport {
  isSetSupported(name: string, minVersion?: string): boolean;
}

export interface OfficeAsyncResult {
  readonly status: string;
  readonly error?: { readonly message?: string };
}

export interface OfficeDocumentContext {
  readonly url?: string;
  readonly addHandlerAsync?: (
    eventType: unknown,
    handler: () => void,
    callback?: (result: OfficeAsyncResult) => void,
  ) => void;
  readonly removeHandlerAsync?: (
    eventType: unknown,
    options: { readonly handler: () => void },
    callback?: (result: OfficeAsyncResult) => void,
  ) => void;
}

export interface OfficeHostInfo {
  readonly host?: Office.HostType | string | null;
  readonly platform?: Office.PlatformType | string | null;
}

export interface OfficeContext {
  readonly document?: OfficeDocumentContext;
  readonly officeTheme?: OfficeTheme;
  readonly requirements?: OfficeRequirementSetSupport;
  readonly host?: Office.HostType | string;
  readonly platform?: Office.PlatformType | string;
  readonly displayLanguage?: string;
  readonly contentLanguage?: string;
}

export interface OfficeNamespace {
  readonly onReady: (callback?: (info: OfficeHostInfo) => void) => Promise<OfficeHostInfo>;
  readonly context?: OfficeContext;
  readonly EventType?: {
    readonly DocumentSelectionChanged?: unknown;
  };
}

export interface ExcelEventHandlerResult {
  remove(): void;
}

export interface ExcelRangeFormatFont {
  name?: string;
  size?: number;
  bold: boolean;
  italic: boolean;
  underline?: string;
  color: string;
  load?(properties: string | Array<string>): ExcelRangeFormatFont;
}

export interface ExcelRangeFormatFill {
  color: string;
  load?(properties: string | Array<string>): ExcelRangeFormatFill;
}

export interface ExcelRangeBorder {
  style: string;
  color: string;
  weight?: string;
  load?(properties: string | Array<string>): ExcelRangeBorder;
}

export interface ExcelRangeBorderCollection {
  getItem(index: string): ExcelRangeBorder;
}

export interface ExcelRangeFormat {
  readonly font: ExcelRangeFormatFont;
  readonly fill: ExcelRangeFormatFill;
  readonly borders?: ExcelRangeBorderCollection;
  horizontalAlignment: string;
  verticalAlignment?: string;
  wrapText?: boolean;
  columnWidth: number;
  rowHeight: number;
  load?(properties: string | Array<string>): ExcelRangeFormat;
  autofitColumns(): void;
  autofitRows(): void;
}

export interface ExcelRangeAreas {
  readonly isNullObject?: boolean;
  readonly areas: {
    items: Array<ExcelRange>;
    load(properties: string | Array<string>): unknown;
  };
  load(properties: string | Array<string>): ExcelRangeAreas;
}

export interface ExcelRangeSort {
  apply(
    fields: ReadonlyArray<{ readonly key: number; readonly ascending?: boolean }>,
    matchCase?: boolean,
    hasHeaders?: boolean,
  ): void;
}

export interface ExcelConditionalFormat {
  readonly cellValue?: {
    rule: { readonly formula1: string; readonly formula2?: string; readonly operator: string };
    readonly format: {
      readonly fill: { color?: string };
      readonly font: { color?: string; bold?: boolean };
    };
  };
  readonly custom?: {
    rule: { readonly formula: string };
    readonly format: {
      readonly fill: { color?: string };
      readonly font: { color?: string; bold?: boolean };
    };
  };
  readonly colorScale?: {
    criteria?: unknown;
  };
  readonly dataBar?: {
    barDirection?: string;
  };
}

export interface ExcelConditionalFormatCollection {
  add(type: string): ExcelConditionalFormat;
  clearAll(): void;
}

export interface ExcelDataValidation {
  rule: unknown;
  errorAlert?: {
    showAlert?: boolean;
    message?: string;
    style?: string;
  };
  clear(): void;
}

export interface ExcelRange {
  address: string;
  rowIndex: number;
  columnIndex: number;
  rowCount: number;
  columnCount: number;
  values: Array<Array<string | number | boolean>>;
  formulas: Array<Array<string | number | boolean>>;
  text: Array<Array<string>>;
  numberFormat: Array<Array<string>>;
  isNullObject?: boolean;
  readonly format: ExcelRangeFormat;
  readonly sort?: ExcelRangeSort;
  readonly conditionalFormats?: ExcelConditionalFormatCollection;
  readonly dataValidation?: ExcelDataValidation;
  load(properties: string | Array<string>): ExcelRange;
  select(): void;
  getCell?: (row: number, column: number) => ExcelRange;
  getResizedRange(deltaRows: number, deltaColumns: number): ExcelRange;
  getMergedAreasOrNullObject?: () => ExcelRangeAreas;
  clear?: (applyTo?: "All" | "Contents" | "Formats") => void;
  insert?: (shiftDirection: "Down" | "Right") => ExcelRange;
  delete?: (shiftDirection: "Up" | "Left") => void;
  merge?: (across?: boolean) => void;
  unmerge?: () => void;
  getEntireRow?: () => ExcelRange;
  getEntireColumn?: () => ExcelRange;
  replaceAll?: (
    text: string,
    replacement: string,
    criteria: { readonly completeMatch?: boolean; readonly matchCase?: boolean },
  ) => { readonly value: number };
}

export interface ExcelTableRowCollection {
  add(index?: number, values?: Array<Array<string | number | boolean>>): unknown;
}

export interface ExcelTableItem {
  name: string;
  readonly rows?: ExcelTableRowCollection;
  getRange(): ExcelRange;
  getHeaderRowRange?: () => ExcelRange;
  getDataBodyRange?: () => ExcelRange;
  delete(): void;
  load(properties: string | Array<string>): ExcelTableItem;
}

export interface ExcelTableCollection {
  items: Array<ExcelTableItem>;
  load(properties: string | Array<string>): ExcelTableCollection;
  add(address: string | ExcelRange, hasHeaders: boolean): ExcelTableItem;
  getItem(name: string): ExcelTableItem;
  getItemOrNullObject?: (name: string) => ExcelTableItem & { readonly isNullObject?: boolean };
}

export interface ExcelChartTitle {
  text: string;
  load?(properties: string | Array<string>): ExcelChartTitle;
}

export interface ExcelChartItem {
  name: string;
  chartType: string;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  readonly title: ExcelChartTitle;
  delete(): void;
  load(properties: string | Array<string>): ExcelChartItem;
}

export interface ExcelChartCollection {
  items: Array<ExcelChartItem>;
  load(properties: string | Array<string>): ExcelChartCollection;
  add(type: string, sourceData: ExcelRange, seriesBy?: string): ExcelChartItem;
  getItem(name: string): ExcelChartItem;
  getItemOrNullObject?: (name: string) => ExcelChartItem & { readonly isNullObject?: boolean };
}

export interface ExcelPivotHierarchyCollection {
  items: Array<{ readonly name: string }>;
  load(properties: string | Array<string>): ExcelPivotHierarchyCollection;
}

export interface ExcelPivotTableItem {
  readonly name: string;
  readonly layout?: {
    getRange?: () => ExcelRange;
  };
  readonly rowHierarchies?: ExcelPivotHierarchyCollection;
  readonly columnHierarchies?: ExcelPivotHierarchyCollection;
  readonly dataHierarchies?: ExcelPivotHierarchyCollection;
  load?(properties: string | Array<string>): ExcelPivotTableItem;
}

export interface ExcelPivotTableCollection {
  items: Array<ExcelPivotTableItem>;
  load(properties: string | Array<string>): ExcelPivotTableCollection;
}

export interface ExcelNamedItem {
  name: string;
  value: unknown;
  formula?: string;
  getRangeOrNullObject?: () => ExcelRange;
  load(properties: string | Array<string>): ExcelNamedItem;
}

export interface ExcelNamedItemCollection {
  items: Array<ExcelNamedItem>;
  load(properties: string | Array<string>): ExcelNamedItemCollection;
  getItemOrNullObject?: (name: string) => ExcelNamedItem & { readonly isNullObject?: boolean };
}

export interface ExcelFreezePanes {
  freezeRows(count: number): void;
  freezeColumns(count: number): void;
  unfreeze(): void;
  getLocationOrNullObject?: () => ExcelRange;
}

export interface ExcelAutoFilter {
  apply(range: string | ExcelRange, columnIndex?: number, criteria?: Excel.FilterCriteria): void;
  remove(): void;
}

export interface ExcelWorksheet {
  name: string;
  position: number;
  visibility: string;
  readonly tables: ExcelTableCollection;
  readonly charts: ExcelChartCollection;
  readonly pivotTables?: ExcelPivotTableCollection;
  readonly freezePanes: ExcelFreezePanes;
  readonly autoFilter?: ExcelAutoFilter;
  readonly comments?: ExcelCommentCollection;
  readonly onSelectionChanged: {
    add(handler: (event: { readonly address?: string }) => Promise<void>): ExcelEventHandlerResult;
  };
  load(properties: string | Array<string>): ExcelWorksheet;
  activate(): void;
  delete(): void;
  copy(positionType?: string, relativeTo?: ExcelWorksheet): ExcelWorksheet;
  getRange(address?: string): ExcelRange;
  getRangeByIndexes?: (
    startRow: number,
    startColumn: number,
    rowCount: number,
    columnCount: number,
  ) => ExcelRange;
  getUsedRangeOrNullObject(valuesOnly?: boolean): ExcelRange;
  replaceAll?: (
    text: string,
    replacement: string,
    criteria: { readonly completeMatch?: boolean; readonly matchCase?: boolean },
  ) => { readonly value: number };
}

export interface ExcelWorksheetCollection {
  items: Array<ExcelWorksheet>;
  readonly onActivated?: {
    add(
      handler: (event: { readonly worksheetId?: string }) => Promise<void>,
    ): ExcelEventHandlerResult;
  };
  load(properties: string | Array<string>): ExcelWorksheetCollection;
  getActiveWorksheet(): ExcelWorksheet;
  getItem(key: string): ExcelWorksheet;
  add(name?: string): ExcelWorksheet;
}

export interface ExcelCommentReply {
  id: string;
  authorName?: string;
  authorEmail?: string;
  creationDate?: Date | string;
  content: string;
  load(properties: string | Array<string>): ExcelCommentReply;
}

export interface ExcelCommentReplyCollection {
  items: Array<ExcelCommentReply>;
  add(content: string): ExcelCommentReply;
  load(properties: string | Array<string>): ExcelCommentReplyCollection;
}

export interface ExcelComment {
  id: string;
  authorName?: string;
  authorEmail?: string;
  creationDate?: Date | string;
  resolved?: boolean;
  content: string;
  readonly replies?: ExcelCommentReplyCollection;
  getLocation?: () => ExcelRange;
  delete?: () => void;
  load(properties: string | Array<string>): ExcelComment;
}

export interface ExcelCommentCollection {
  items?: Array<ExcelComment>;
  add(cellAddress: string | ExcelRange, content: string): ExcelComment;
  getItem?: (id: string) => ExcelComment;
  getItemOrNullObject?: (id: string) => ExcelComment & { readonly isNullObject?: boolean };
  load?(properties: string | Array<string>): ExcelCommentCollection;
}

export interface ExcelWorkbook {
  name?: string;
  readonly worksheets: ExcelWorksheetCollection;
  readonly names: ExcelNamedItemCollection;
  readonly comments?: ExcelCommentCollection;
  readonly onSelectionChanged?: {
    add(handler: (event: unknown) => Promise<void>): ExcelEventHandlerResult;
  };
  load(properties: string | Array<string>): ExcelWorkbook;
  getSelectedRange(): ExcelRange;
  save?: (saveBehavior?: "Save" | "Prompt") => void;
}

export interface ExcelRequestContext {
  readonly workbook: ExcelWorkbook;
  sync(): Promise<void>;
}

export interface ExcelNamespace {
  readonly run: <T>(batch: (context: ExcelRequestContext) => Promise<T>) => Promise<T>;
}

/* Word.js ambient types */

export interface WordClientResult<T> {
  readonly value: T;
}

export interface WordFont {
  bold: boolean;
  italic: boolean;
  color: string;
}

export interface WordCommentReply {
  id?: string;
  authorName?: string;
  authorEmail?: string;
  creationDate?: Date | string;
  content?: string;
  load(properties: string | Array<string>): WordCommentReply;
}

export interface WordCommentReplyCollection {
  items: Array<WordCommentReply>;
  load(properties: string | Array<string>): WordCommentReplyCollection;
}

export interface WordComment {
  id?: string;
  authorName?: string;
  authorEmail?: string;
  creationDate?: Date | string;
  resolved?: boolean;
  content?: string;
  readonly replies?: WordCommentReplyCollection;
  load(properties: string | Array<string>): WordComment;
  getRange?: () => WordRange;
  reply?: (commentText: string) => WordCommentReply;
  delete?: () => void;
}

export interface WordCommentCollection {
  items: Array<WordComment>;
  load(properties: string | Array<string>): WordCommentCollection;
}

export interface WordTrackedChange {
  author?: string;
  date?: Date | string;
  text?: string;
  type?: string;
  load(properties: string | Array<string>): WordTrackedChange;
  getRange?: () => WordRange;
  accept?: () => void;
  reject?: () => void;
}

export interface WordTrackedChangeCollection {
  items: Array<WordTrackedChange>;
  load(properties: string | Array<string>): WordTrackedChangeCollection;
}

export interface WordTableCellBody {
  text?: string;
  load?(properties: string | Array<string>): WordTableCellBody;
  getRange?: (rangeLocation?: "Whole" | "Content" | "Start" | "End") => WordRange;
  insertText(text: string, insertLocation: "Replace" | "Start" | "End"): WordRange;
  insertParagraph?: (text: string, insertLocation: "Start" | "End") => WordParagraph;
  insertHtml?: (html: string, insertLocation: "Replace" | "Start" | "End") => WordRange;
  search?: (
    searchText: string,
    searchOptions?: { readonly matchCase?: boolean; readonly matchWholeWord?: boolean },
  ) => WordRangeCollection;
  clear?: () => void;
}

export interface WordTableCell {
  readonly isNullObject?: boolean;
  rowIndex?: number;
  cellIndex?: number;
  value?: string;
  readonly body?: WordTableCellBody;
  load(properties: string | Array<string>): WordTableCell;
}

export interface WordTableCellCollection {
  items: Array<WordTableCell>;
  load(properties: string | Array<string>): WordTableCellCollection;
}

export interface WordTableRow {
  rowIndex?: number;
  values?: Array<Array<string>>;
  readonly cells?: WordTableCellCollection;
  load(properties: string | Array<string>): WordTableRow;
  insertRows?: (
    insertLocation: "Before" | "After",
    rowCount: number,
    values?: Array<Array<string>>,
  ) => WordTableRowCollection;
  delete?: () => void;
}

export interface WordTableRowCollection {
  items: Array<WordTableRow>;
  load(properties: string | Array<string>): WordTableRowCollection;
}

export interface WordTable {
  readonly isNullObject?: boolean;
  rowCount?: number;
  headerRowCount?: number;
  style?: string;
  values?: Array<Array<string>>;
  readonly rows?: WordTableRowCollection;
  load(properties: string | Array<string>): WordTable;
  getRange?: (rangeLocation?: "Whole" | "Start" | "End" | "After") => WordRange;
  getCell?: (rowIndex: number, cellIndex: number) => WordTableCell;
  addRows?: (
    insertLocation: "Start" | "End",
    rowCount: number,
    values?: Array<Array<string>>,
  ) => WordTableRowCollection;
  deleteRows?: (rowIndex: number, rowCount?: number) => void;
}

export interface WordTableCollection {
  items: Array<WordTable>;
  load(properties: string | Array<string>): WordTableCollection;
}

export interface WordRange {
  text: string;
  readonly font: WordFont;
  readonly paragraphs: WordParagraphCollection;
  readonly tables?: WordTableCollection;
  readonly parentTableOrNullObject?: WordTable;
  readonly parentTableCellOrNullObject?: WordTableCell;
  load(properties: string | Array<string>): WordRange;
  select(): void;
  getRange?: (rangeLocation?: "Whole" | "Content" | "Start" | "End" | "After") => WordRange;
  expandTo?(range: WordRange): WordRange;
  compareLocationWith?(range: WordRange): WordClientResult<string>;
  getHtml?: () => WordClientResult<string>;
  getOoxml?: () => WordClientResult<string>;
  insertText(
    text: string,
    insertLocation: "Replace" | "Before" | "After" | "Start" | "End",
  ): WordRange;
  insertParagraph?: (text: string, insertLocation: "Before" | "After") => WordParagraph;
  insertHtml?: (
    html: string,
    insertLocation: "Replace" | "Before" | "After" | "Start" | "End",
  ) => WordRange;
  insertOoxml?: (
    ooxml: string,
    insertLocation: "Replace" | "Before" | "After" | "Start" | "End",
  ) => WordRange;
  insertTable?: (
    rowCount: number,
    columnCount: number,
    insertLocation: "Before" | "After",
    values?: Array<Array<string>>,
  ) => WordTable;
  delete?: () => void;
  insertComment?: (commentText: string) => WordComment;
  search(
    searchText: string,
    searchOptions?: { readonly matchCase?: boolean; readonly matchWholeWord?: boolean },
  ): WordRangeCollection;
}

export interface WordRangeCollection {
  items: Array<WordRange>;
  load(properties: string | Array<string>): WordRangeCollection;
}

export interface WordParagraph {
  text: string;
  style: string;
  styleBuiltIn?: string;
  alignment?: string;
  readonly font: WordFont;
  readonly parentTableOrNullObject?: WordTable;
  readonly parentTableCellOrNullObject?: WordTableCell;
  load(properties: string | Array<string>): WordParagraph;
  select(): void;
  getRange(rangeLocation?: "Whole" | "Content" | "Start" | "End" | "After"): WordRange;
  insertText(text: string, insertLocation: "Replace" | "Start" | "End"): WordRange;
  insertParagraph?: (text: string, insertLocation: "Before" | "After") => WordParagraph;
  insertHtml?: (html: string, insertLocation: "Replace" | "Start" | "End") => WordRange;
  insertOoxml?: (ooxml: string, insertLocation: "Replace" | "Start" | "End") => WordRange;
  insertTable?: (
    rowCount: number,
    columnCount: number,
    insertLocation: "Before" | "After",
    values?: Array<Array<string>>,
  ) => WordTable;
  delete?: () => void;
  search(
    searchText: string,
    searchOptions?: { readonly matchCase?: boolean; readonly matchWholeWord?: boolean },
  ): WordRangeCollection;
}

export interface WordParagraphCollection {
  items: Array<WordParagraph>;
  load(properties: string | Array<string>): WordParagraphCollection;
}

export interface WordBody {
  readonly paragraphs: WordParagraphCollection;
  readonly tables: WordTableCollection;
  getRange?: (rangeLocation?: "Whole" | "Content" | "Start" | "End") => WordRange;
  getHtml?: () => WordClientResult<string>;
  getOoxml?: () => WordClientResult<string>;
  insertParagraph(text: string, insertLocation: "Start" | "End"): WordParagraph;
  insertText?: (text: string, insertLocation: "Replace" | "Start" | "End") => WordRange;
  insertHtml?: (html: string, insertLocation: "Replace" | "Start" | "End") => WordRange;
  insertOoxml?: (ooxml: string, insertLocation: "Replace" | "Start" | "End") => WordRange;
  insertTable?: (
    rowCount: number,
    columnCount: number,
    insertLocation: "Start" | "End",
    values?: Array<Array<string>>,
  ) => WordTable;
  getComments?: () => WordCommentCollection;
  getTrackedChanges?: () => WordTrackedChangeCollection;
  clear?: () => void;
  search(
    searchText: string,
    searchOptions?: { readonly matchCase?: boolean; readonly matchWholeWord?: boolean },
  ): WordRangeCollection;
}

export interface WordDocumentProperties {
  title?: string;
  load(properties: string | Array<string>): WordDocumentProperties;
}

export interface WordHeaderFooterBody {
  text?: string;
  load(properties: string | Array<string>): WordHeaderFooterBody;
}

export interface WordSection {
  getHeader?: (type: "Primary" | "FirstPage" | "EvenPages") => WordHeaderFooterBody;
  getFooter?: (type: "Primary" | "FirstPage" | "EvenPages") => WordHeaderFooterBody;
  load?(properties: string | Array<string>): WordSection;
}

export interface WordSectionCollection {
  items: Array<WordSection>;
  load(properties: string | Array<string>): WordSectionCollection;
}

export interface WordDocument {
  readonly body: WordBody;
  readonly sections?: WordSectionCollection;
  readonly properties?: WordDocumentProperties;
  changeTrackingMode?: string;
  load(properties: string | Array<string>): WordDocument;
  getSelection(): WordRange;
  save?: (saveBehavior?: "Save" | "Prompt") => void;
}

export interface WordRequestContext {
  readonly document: WordDocument;
  sync(): Promise<void>;
}

export interface WordNamespace {
  readonly run: <T>(batch: (context: WordRequestContext) => Promise<T>) => Promise<T>;
}

/* PowerPoint.js ambient types */

export interface PptClientResult<T> {
  readonly value: T;
}

export interface PptTextFont {
  name?: string | null;
  size?: number | null;
  bold?: boolean | null;
  italic?: boolean | null;
  color?: string | null;
  load?(properties: string | Array<string>): PptTextFont;
}

export interface PptShapeFill {
  foregroundColor?: string;
  setSolidColor?(color: string): void;
  clear?(): void;
  load?(properties: string | Array<string>): PptShapeFill;
}

export interface PptShapeLineFormat {
  color?: string;
  weight?: number;
  visible?: boolean;
  load?(properties: string | Array<string>): PptShapeLineFormat;
}

export interface PptBulletFormat {
  visible?: boolean | null;
  load?(properties: string | Array<string>): PptBulletFormat;
}

export interface PptParagraphFormat {
  horizontalAlignment?:
    | "Left"
    | "Center"
    | "Right"
    | "Justify"
    | "JustifyLow"
    | "Distributed"
    | "ThaiDistributed"
    | null;
  readonly bulletFormat?: PptBulletFormat;
  load?(properties: string | Array<string>): PptParagraphFormat;
}

export interface PptTextRange {
  text: string;
  readonly font?: PptTextFont;
  readonly paragraphFormat?: PptParagraphFormat;
  load(properties: string | Array<string>): PptTextRange;
}

export interface PptTextFrame {
  hasText?: boolean;
  readonly textRange: PptTextRange;
  load(properties: string | Array<string>): PptTextFrame;
}

/**
 * Official PowerPoint.js `PowerPoint.TableCell` shape (PowerPointApi 1.8+).
 * Cells expose `text` directly — there is no `textFrame` property on TableCell.
 */
export interface PptTableCell {
  text?: string;
  load?(properties: string | Array<string>): PptTableCell;
}

export interface PptTableRow {
  readonly rowIndex?: number;
  height?: number;
  load?(properties: string | Array<string>): PptTableRow;
}

/**
 * Official PowerPoint.js `PowerPoint.Table` shape (PowerPointApi 1.8+).
 * `values` is read-only; individual cell writes must go through `getCellOrNullObject(r, c).text`.
 */
export interface PptTable {
  readonly rowCount?: number;
  readonly columnCount?: number;
  readonly values?: ReadonlyArray<ReadonlyArray<string>>;
  readonly rows?: {
    items: Array<PptTableRow>;
    load(properties: string | Array<string>): unknown;
  };
  getCellOrNullObject?: (
    rowIndex: number,
    columnIndex: number,
  ) => PptTableCell & {
    readonly isNullObject?: boolean;
  };
  load(properties: string | Array<string>): PptTable;
}

export interface PptPlaceholderFormat {
  type?: string | undefined;
  load?(properties: string | Array<string>): PptPlaceholderFormat;
}

export interface PptShapeGroup {
  readonly shapes: PptShapeScopedCollection;
  load?(properties: string | Array<string>): PptShapeGroup;
}

/**
 * `placeholderFormat` throws on `sync()` unless `type === "Placeholder"`; `textFrame` throws on
 * non-text shapes (`Table`, `Image`, `Line`, `Group`). Tables use `shape.getTable()`, not `.table`.
 */
export interface PptShape {
  id: string;
  name: string;
  type: string;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  readonly placeholderFormat?: PptPlaceholderFormat;
  readonly group?: PptShapeGroup;
  readonly fill?: PptShapeFill;
  readonly lineFormat?: PptShapeLineFormat;
  readonly textFrame?: PptTextFrame;
  getTable?(): PptTable;
  load(properties: string | Array<string>): PptShape;
  delete(): void;
}

export interface PptShapeAddOptions {
  readonly left?: number;
  readonly top?: number;
  readonly width?: number;
  readonly height?: number;
}

export interface PptShapeCollection {
  items: Array<PptShape>;
  load(properties: string | Array<string>): PptShapeCollection;
  addTextBox(text: string, options?: PptShapeAddOptions): PptShape;
  addGeometricShape?: (
    geometricShapeType: PowerPoint.GeometricShapeType,
    options?: PptShapeAddOptions,
  ) => PptShape;
  addLine?: (
    connectorType?: "Straight" | "Elbow" | "Curve",
    options?: PptShapeAddOptions,
  ) => PptShape;
  addTable?: (
    rowCount: number,
    columnCount: number,
    options?: {
      readonly values?: Array<Array<string>>;
      readonly left?: number;
      readonly top?: number;
      readonly width?: number;
      readonly height?: number;
    },
  ) => PptShape;
  getItemOrNullObject?(id: string): PptShape & { readonly isNullObject?: boolean };
}

export interface PptSlideLayout {
  id: string;
  name: string;
  load(properties: string | Array<string>): PptSlideLayout;
}

export interface PptSlideMaster {
  id: string;
  name: string;
  readonly layouts: {
    items: Array<PptSlideLayout>;
    load(properties: string | Array<string>): unknown;
  };
  load(properties: string | Array<string>): PptSlideMaster;
}

/**
 * Official PowerPoint.js `PowerPoint.Slide` shape.
 * PowerPoint Office.js does NOT expose `duplicate()` or `notesSlide`;
 * slide cloning uses `exportAsBase64()` (PowerPointApi 1.8+) + `insertSlidesFromBase64()`.
 */
export interface PptSlide {
  id: string;
  readonly index?: number;
  readonly layout?: PptSlideLayout;
  readonly shapes: PptShapeCollection;
  load(properties: string | Array<string>): PptSlide;
  delete(): void;
  exportAsBase64?: () => PptClientResult<string>;
  moveTo?: (slideIndex: number) => void;
  setSelectedShapes?: (shapeIds: Array<string>) => void;
}

export interface PptAddSlideOptions {
  readonly slideMasterId?: string;
  readonly layoutId?: string;
}

/**
 * Official PowerPoint.js `PowerPoint.SlideCollection` shape.
 * `add()` returns `void` (appends to the end of the presentation), NEVER a `PptSlide`.
 */
export interface PptSlideCollection {
  items: Array<PptSlide>;
  load(properties: string | Array<string>): PptSlideCollection;
  add(options?: PptAddSlideOptions): void;
  exportAsBase64Presentation?: (values: Array<string>) => PptClientResult<string>;
  getItemOrNullObject?: (id: string) => PptSlide & { readonly isNullObject?: boolean };
}

export interface PptInsertSlideOptions {
  readonly formatting?: "KeepSourceFormatting" | "UseDestinationTheme";
  readonly targetSlideId?: string;
  readonly sourceSlideIds?: Array<string>;
}

export interface PptPageSetup {
  slideWidth?: number;
  slideHeight?: number;
  load(properties: string | Array<string>): PptPageSetup;
}

export interface PptShapeScopedCollection {
  items: Array<PptShape>;
  load(properties: string | Array<string>): PptShapeScopedCollection;
}

export interface PptSlideScopedCollection {
  items: Array<PptSlide>;
  load(properties: string | Array<string>): PptSlideScopedCollection;
}

export interface PptPresentation {
  title?: string;
  readonly pageSetup?: PptPageSetup;
  readonly slideMasters?: {
    items: Array<PptSlideMaster>;
    load(properties: string | Array<string>): unknown;
  };
  readonly slides: PptSlideCollection;
  load(properties: string | Array<string>): PptPresentation;
  getSelectedSlides(): PptSlideScopedCollection;
  getSelectedShapes?(): PptShapeScopedCollection;
  setSelectedSlides?(slideIds: Array<string>): void;
  insertSlidesFromBase64?(base64File: string, options?: PptInsertSlideOptions): void;
}

export interface PptRequestContext {
  readonly presentation: PptPresentation;
  sync(): Promise<void>;
}

export interface PowerPointNamespace {
  readonly run: <T>(batch: (context: PptRequestContext) => Promise<T>) => Promise<T>;
}

declare global {
  interface Window {
    Office?: OfficeNamespace;
    Excel?: ExcelNamespace;
    Word?: WordNamespace;
    PowerPoint?: PowerPointNamespace;
  }
}
