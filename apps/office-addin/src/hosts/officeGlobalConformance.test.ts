/// <reference types="office-js" />
import { describe, expect, it } from "@effect/vitest";

import type {
  ExcelAutoFilter,
  ExcelChartCollection,
  ExcelChartItem,
  ExcelChartTitle,
  ExcelComment,
  ExcelCommentCollection,
  ExcelCommentReply,
  ExcelCommentReplyCollection,
  ExcelConditionalFormat,
  ExcelConditionalFormatCollection,
  ExcelDataValidation,
  ExcelEventHandlerResult,
  ExcelFreezePanes,
  ExcelNamedItem,
  ExcelNamedItemCollection,
  ExcelNamespace,
  ExcelPivotTableCollection,
  ExcelPivotTableItem,
  ExcelRange,
  ExcelRangeAreas,
  ExcelRangeBorder,
  ExcelRangeBorderCollection,
  ExcelRangeFormat,
  ExcelRangeFormatFill,
  ExcelRangeFormatFont,
  ExcelRangeSort,
  ExcelRequestContext,
  ExcelTableCollection,
  ExcelTableItem,
  ExcelTableRowCollection,
  ExcelWorkbook,
  ExcelWorksheet,
  ExcelWorksheetCollection,
  OfficeContext,
  OfficeDocumentContext,
  OfficeNamespace,
  PowerPointNamespace,
  PptBulletFormat,
  PptInsertSlideOptions,
  PptPageSetup,
  PptParagraphFormat,
  PptPlaceholderFormat,
  PptPresentation,
  PptRequestContext,
  PptShape,
  PptShapeCollection,
  PptShapeFill,
  PptShapeGroup,
  PptShapeLineFormat,
  PptSlide,
  PptSlideCollection,
  PptSlideLayout,
  PptSlideMaster,
  PptTable,
  PptTableCell,
  PptTableRow,
  PptTextFont,
  PptTextFrame,
  PptTextRange,
  WordBody,
  WordComment,
  WordCommentCollection,
  WordCommentReply,
  WordCommentReplyCollection,
  WordDocument,
  WordDocumentProperties,
  WordFont,
  WordHeaderFooterBody,
  WordNamespace,
  WordParagraph,
  WordParagraphCollection,
  WordRange,
  WordRangeCollection,
  WordRequestContext,
  WordSection,
  WordSectionCollection,
  WordTable,
  WordTableCell,
  WordTableCellBody,
  WordTableCellCollection,
  WordTableCollection,
  WordTableRow,
  WordTableRowCollection,
  WordTrackedChange,
  WordTrackedChangeCollection,
} from "./officeGlobal.d.ts";

// Reject nonexistent Office.js keys and verify official `@types/office-js` types satisfy our ambient contracts.
type AssertKeysExist<Adapter, Official> =
  Exclude<keyof Adapter, keyof Official> extends never
    ? true
    : Exclude<keyof Adapter, keyof Official>;
type AssertTrue<T extends true> = T;
type AssertAssignable<To, _From extends To> = true;

type _OfficeContextKeys = AssertTrue<AssertKeysExist<OfficeContext, Office.Context>>;
type _OfficeDocumentKeys = AssertTrue<AssertKeysExist<OfficeDocumentContext, Office.Document>>;
type _OfficeNamespaceKeys = AssertTrue<AssertKeysExist<OfficeNamespace, typeof Office>>;

type _PptFontKeys = AssertTrue<AssertKeysExist<PptTextFont, PowerPoint.ShapeFont>>;
type _PptFillKeys = AssertTrue<AssertKeysExist<PptShapeFill, PowerPoint.ShapeFill>>;
type _PptLineKeys = AssertTrue<AssertKeysExist<PptShapeLineFormat, PowerPoint.ShapeLineFormat>>;
type _PptBulletKeys = AssertTrue<AssertKeysExist<PptBulletFormat, PowerPoint.BulletFormat>>;
type _PptParaFmtKeys = AssertTrue<AssertKeysExist<PptParagraphFormat, PowerPoint.ParagraphFormat>>;
type _PptTextRangeKeys = AssertTrue<AssertKeysExist<PptTextRange, PowerPoint.TextRange>>;
type _PptTextFrameKeys = AssertTrue<AssertKeysExist<PptTextFrame, PowerPoint.TextFrame>>;
type _PptTableCellKeys = AssertTrue<AssertKeysExist<PptTableCell, PowerPoint.TableCell>>;
type _PptTableRowKeys = AssertTrue<AssertKeysExist<PptTableRow, PowerPoint.TableRow>>;
type _PptTableKeys = AssertTrue<AssertKeysExist<PptTable, PowerPoint.Table>>;
type _PptPlaceholderKeys = AssertTrue<
  AssertKeysExist<PptPlaceholderFormat, PowerPoint.PlaceholderFormat>
>;
type _PptShapeGroupKeys = AssertTrue<AssertKeysExist<PptShapeGroup, PowerPoint.ShapeGroup>>;
type _PptShapeKeys = AssertTrue<AssertKeysExist<PptShape, PowerPoint.Shape>>;
type _PptShapeColKeys = AssertTrue<AssertKeysExist<PptShapeCollection, PowerPoint.ShapeCollection>>;
type _PptSlideLayoutKeys = AssertTrue<AssertKeysExist<PptSlideLayout, PowerPoint.SlideLayout>>;
type _PptSlideMasterKeys = AssertTrue<AssertKeysExist<PptSlideMaster, PowerPoint.SlideMaster>>;
type _PptSlideKeys = AssertTrue<AssertKeysExist<PptSlide, PowerPoint.Slide>>;
type _PptSlideColKeys = AssertTrue<AssertKeysExist<PptSlideCollection, PowerPoint.SlideCollection>>;
type _PptInsertOptsKeys = AssertTrue<
  AssertKeysExist<PptInsertSlideOptions, PowerPoint.InsertSlideOptions>
>;
type _PptPageSetupKeys = AssertTrue<AssertKeysExist<PptPageSetup, PowerPoint.PageSetup>>;
type _PptPresentationKeys = AssertTrue<AssertKeysExist<PptPresentation, PowerPoint.Presentation>>;
type _PptRequestCtxKeys = AssertTrue<AssertKeysExist<PptRequestContext, PowerPoint.RequestContext>>;

type _PptSlideAssign = AssertAssignable<PptSlide, PowerPoint.Slide>;
type _PptSlideColAssign = AssertAssignable<PptSlideCollection, PowerPoint.SlideCollection>;
type _PptShapeAssign = AssertAssignable<PptShape, PowerPoint.Shape>;
type _PptShapeColAssign = AssertAssignable<PptShapeCollection, PowerPoint.ShapeCollection>;
type _PptTableAssign = AssertAssignable<PptTable, PowerPoint.Table>;
type _PptPresentationAssign = AssertAssignable<PptPresentation, PowerPoint.Presentation>;
type _PptCtxAssign = AssertAssignable<PptRequestContext, PowerPoint.RequestContext>;
type _PptNamespaceAssign = AssertAssignable<PowerPointNamespace, typeof PowerPoint>;

type _WordFontKeys = AssertTrue<AssertKeysExist<WordFont, Word.Font>>;
type _WordCommentReplyKeys = AssertTrue<AssertKeysExist<WordCommentReply, Word.CommentReply>>;
type _WordCommentReplyColKeys = AssertTrue<
  AssertKeysExist<WordCommentReplyCollection, Word.CommentReplyCollection>
>;
type _WordCommentKeys = AssertTrue<AssertKeysExist<WordComment, Word.Comment>>;
type _WordCommentColKeys = AssertTrue<
  AssertKeysExist<WordCommentCollection, Word.CommentCollection>
>;
type _WordTrackedChangeKeys = AssertTrue<AssertKeysExist<WordTrackedChange, Word.TrackedChange>>;
type _WordTrackedChangeColKeys = AssertTrue<
  AssertKeysExist<WordTrackedChangeCollection, Word.TrackedChangeCollection>
>;
type _WordTableCellBodyKeys = AssertTrue<AssertKeysExist<WordTableCellBody, Word.Body>>;
type _WordTableCellKeys = AssertTrue<AssertKeysExist<WordTableCell, Word.TableCell>>;
type _WordTableCellColKeys = AssertTrue<
  AssertKeysExist<WordTableCellCollection, Word.TableCellCollection>
>;
type _WordTableRowKeys = AssertTrue<AssertKeysExist<WordTableRow, Word.TableRow>>;
type _WordTableRowColKeys = AssertTrue<
  AssertKeysExist<WordTableRowCollection, Word.TableRowCollection>
>;
type _WordTableKeys = AssertTrue<AssertKeysExist<WordTable, Word.Table>>;
type _WordTableColKeys = AssertTrue<AssertKeysExist<WordTableCollection, Word.TableCollection>>;
type _WordRangeKeys = AssertTrue<AssertKeysExist<WordRange, Word.Range>>;
type _WordRangeColKeys = AssertTrue<AssertKeysExist<WordRangeCollection, Word.RangeCollection>>;
type _WordParagraphKeys = AssertTrue<AssertKeysExist<WordParagraph, Word.Paragraph>>;
type _WordParagraphColKeys = AssertTrue<
  AssertKeysExist<WordParagraphCollection, Word.ParagraphCollection>
>;
type _WordBodyKeys = AssertTrue<AssertKeysExist<WordBody, Word.Body>>;
type _WordDocPropsKeys = AssertTrue<
  AssertKeysExist<WordDocumentProperties, Word.DocumentProperties>
>;
type _WordHeaderFooterKeys = AssertTrue<AssertKeysExist<WordHeaderFooterBody, Word.Body>>;
type _WordSectionKeys = AssertTrue<AssertKeysExist<WordSection, Word.Section>>;
type _WordSectionColKeys = AssertTrue<
  AssertKeysExist<WordSectionCollection, Word.SectionCollection>
>;
type _WordDocKeys = AssertTrue<AssertKeysExist<WordDocument, Word.Document>>;
type _WordCtxKeys = AssertTrue<AssertKeysExist<WordRequestContext, Word.RequestContext>>;

type _WordDocAssign = AssertAssignable<WordDocument, Word.Document>;
type _WordCtxAssign = AssertAssignable<WordRequestContext, Word.RequestContext>;
const _checkWordRun: WordNamespace["run"] = (batch) => Word.run(batch);
type _WordNamespaceAssign = AssertAssignable<WordNamespace, { readonly run: typeof _checkWordRun }>;

type _ExcelEventKeys = AssertTrue<
  AssertKeysExist<ExcelEventHandlerResult, OfficeExtension.EventHandlerResult<unknown>>
>;
type _ExcelFontKeys = AssertTrue<AssertKeysExist<ExcelRangeFormatFont, Excel.RangeFont>>;
type _ExcelFillKeys = AssertTrue<AssertKeysExist<ExcelRangeFormatFill, Excel.RangeFill>>;
type _ExcelBorderKeys = AssertTrue<AssertKeysExist<ExcelRangeBorder, Excel.RangeBorder>>;
type _ExcelBorderColKeys = AssertTrue<
  AssertKeysExist<ExcelRangeBorderCollection, Excel.RangeBorderCollection>
>;
type _ExcelFmtKeys = AssertTrue<AssertKeysExist<ExcelRangeFormat, Excel.RangeFormat>>;
type _ExcelRangeAreasKeys = AssertTrue<AssertKeysExist<ExcelRangeAreas, Excel.RangeAreas>>;
type _ExcelRangeSortKeys = AssertTrue<AssertKeysExist<ExcelRangeSort, Excel.RangeSort>>;
type _ExcelCondFmtKeys = AssertTrue<
  AssertKeysExist<ExcelConditionalFormat, Excel.ConditionalFormat>
>;
type _ExcelCondFmtColKeys = AssertTrue<
  AssertKeysExist<ExcelConditionalFormatCollection, Excel.ConditionalFormatCollection>
>;
type _ExcelDataValKeys = AssertTrue<AssertKeysExist<ExcelDataValidation, Excel.DataValidation>>;
type _ExcelRangeKeys = AssertTrue<AssertKeysExist<ExcelRange, Excel.Range>>;
type _ExcelTableRowColKeys = AssertTrue<
  AssertKeysExist<ExcelTableRowCollection, Excel.TableRowCollection>
>;
type _ExcelTableKeys = AssertTrue<AssertKeysExist<ExcelTableItem, Excel.Table>>;
type _ExcelTableColKeys = AssertTrue<AssertKeysExist<ExcelTableCollection, Excel.TableCollection>>;
type _ExcelChartTitleKeys = AssertTrue<AssertKeysExist<ExcelChartTitle, Excel.ChartTitle>>;
type _ExcelChartKeys = AssertTrue<AssertKeysExist<ExcelChartItem, Excel.Chart>>;
type _ExcelChartColKeys = AssertTrue<AssertKeysExist<ExcelChartCollection, Excel.ChartCollection>>;
type _ExcelPivotKeys = AssertTrue<AssertKeysExist<ExcelPivotTableItem, Excel.PivotTable>>;
type _ExcelPivotColKeys = AssertTrue<
  AssertKeysExist<ExcelPivotTableCollection, Excel.PivotTableCollection>
>;
type _ExcelNamedKeys = AssertTrue<AssertKeysExist<ExcelNamedItem, Excel.NamedItem>>;
type _ExcelNamedColKeys = AssertTrue<
  AssertKeysExist<ExcelNamedItemCollection, Excel.NamedItemCollection>
>;
type _ExcelFreezeKeys = AssertTrue<AssertKeysExist<ExcelFreezePanes, Excel.WorksheetFreezePanes>>;
type _ExcelAutoFilterKeys = AssertTrue<AssertKeysExist<ExcelAutoFilter, Excel.AutoFilter>>;
type _ExcelWsKeys = AssertTrue<AssertKeysExist<ExcelWorksheet, Excel.Worksheet>>;
type _ExcelWsColKeys = AssertTrue<
  AssertKeysExist<ExcelWorksheetCollection, Excel.WorksheetCollection>
>;
type _ExcelCommentReplyKeys = AssertTrue<AssertKeysExist<ExcelCommentReply, Excel.CommentReply>>;
type _ExcelCommentReplyColKeys = AssertTrue<
  AssertKeysExist<ExcelCommentReplyCollection, Excel.CommentReplyCollection>
>;
type _ExcelCommentKeys = AssertTrue<AssertKeysExist<ExcelComment, Excel.Comment>>;
type _ExcelCommentColKeys = AssertTrue<
  AssertKeysExist<ExcelCommentCollection, Excel.CommentCollection>
>;
type _ExcelWbKeys = AssertTrue<AssertKeysExist<ExcelWorkbook, Excel.Workbook>>;
type _ExcelCtxKeys = AssertTrue<AssertKeysExist<ExcelRequestContext, Excel.RequestContext>>;

type _ExcelWbAssign = AssertAssignable<ExcelWorkbook, Excel.Workbook>;
type _ExcelCtxAssign = AssertAssignable<ExcelRequestContext, Excel.RequestContext>;
type _ExcelNamespaceAssign = AssertAssignable<ExcelNamespace, typeof Excel>;

// Keep references live so unused-type lint rules stay happy.
export type _OfficeJsConformanceChecks = [
  _OfficeContextKeys,
  _OfficeDocumentKeys,
  _OfficeNamespaceKeys,
  _PptFontKeys,
  _PptFillKeys,
  _PptLineKeys,
  _PptBulletKeys,
  _PptParaFmtKeys,
  _PptTextRangeKeys,
  _PptTextFrameKeys,
  _PptTableCellKeys,
  _PptTableRowKeys,
  _PptTableKeys,
  _PptPlaceholderKeys,
  _PptShapeGroupKeys,
  _PptShapeKeys,
  _PptShapeColKeys,
  _PptSlideLayoutKeys,
  _PptSlideMasterKeys,
  _PptSlideKeys,
  _PptSlideColKeys,
  _PptInsertOptsKeys,
  _PptPageSetupKeys,
  _PptPresentationKeys,
  _PptRequestCtxKeys,
  _PptSlideAssign,
  _PptSlideColAssign,
  _PptShapeAssign,
  _PptShapeColAssign,
  _PptTableAssign,
  _PptPresentationAssign,
  _PptCtxAssign,
  _PptNamespaceAssign,
  _WordFontKeys,
  _WordCommentReplyKeys,
  _WordCommentReplyColKeys,
  _WordCommentKeys,
  _WordCommentColKeys,
  _WordTrackedChangeKeys,
  _WordTrackedChangeColKeys,
  _WordTableCellBodyKeys,
  _WordTableCellKeys,
  _WordTableCellColKeys,
  _WordTableRowKeys,
  _WordTableRowColKeys,
  _WordTableKeys,
  _WordTableColKeys,
  _WordRangeKeys,
  _WordRangeColKeys,
  _WordParagraphKeys,
  _WordParagraphColKeys,
  _WordBodyKeys,
  _WordDocPropsKeys,
  _WordHeaderFooterKeys,
  _WordSectionKeys,
  _WordSectionColKeys,
  _WordDocKeys,
  _WordCtxKeys,
  _WordDocAssign,
  _WordCtxAssign,
  _WordNamespaceAssign,
  _ExcelEventKeys,
  _ExcelFontKeys,
  _ExcelFillKeys,
  _ExcelBorderKeys,
  _ExcelBorderColKeys,
  _ExcelFmtKeys,
  _ExcelRangeAreasKeys,
  _ExcelRangeSortKeys,
  _ExcelCondFmtKeys,
  _ExcelCondFmtColKeys,
  _ExcelDataValKeys,
  _ExcelRangeKeys,
  _ExcelTableRowColKeys,
  _ExcelTableKeys,
  _ExcelTableColKeys,
  _ExcelChartTitleKeys,
  _ExcelChartKeys,
  _ExcelChartColKeys,
  _ExcelPivotKeys,
  _ExcelPivotColKeys,
  _ExcelNamedKeys,
  _ExcelNamedColKeys,
  _ExcelFreezeKeys,
  _ExcelAutoFilterKeys,
  _ExcelWsKeys,
  _ExcelWsColKeys,
  _ExcelCommentReplyKeys,
  _ExcelCommentReplyColKeys,
  _ExcelCommentKeys,
  _ExcelCommentColKeys,
  _ExcelWbKeys,
  _ExcelCtxKeys,
  _ExcelWbAssign,
  _ExcelCtxAssign,
  _ExcelNamespaceAssign,
];

describe("officeGlobal @types/office-js conformance", () => {
  it("compiles against official @types/office-js definitions", () => {
    expect(true).toBe(true);
  });
});
