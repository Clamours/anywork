import type { CompactOfficeOperationStep } from "@t3tools/shared/officeToolSummary";
import type { AddinLocale } from "./i18n.ts";

interface OfficeStepLocalePack {
  readonly showAllSteps: string;
  readonly showFewerSteps: string;
  readonly loadingSteps: string;
  readonly targetTableRow: string;
  readonly targetTable: string;
  readonly targetParagraph: string;
  readonly targetSlide: string;
  readonly targetComment: string;
  readonly targetBlocks: string;
  readonly updatedCells: string;
  readonly updatedCellOne?: string;
  readonly updatedTableCells: string;
  readonly replacedParagraphText: string;
  readonly replacedParagraph: string;
  readonly insertedParagraphText: string;
  readonly insertedParagraph: string;
  readonly deletedParagraph: string;
  readonly addedRows: string;
  readonly addedRowOne?: string;
  readonly addedTableRows: string;
  readonly deletedRows: string;
  readonly deletedRowOne?: string;
  readonly deletedTableRows: string;
  readonly insertedRowTable: string;
  readonly insertedTable: string;
  readonly replacedCount: string;
  readonly findReplaceText: string;
  readonly findReplace: string;
  readonly formattedParagraphStyle: string;
  readonly formattedParagraph: string;
  readonly updatedCommentedRange: string;
  readonly replacedDocumentBody: string;
  readonly wroteCells: string;
  readonly wroteCellOne?: string;
  readonly wroteFormulas: string;
  readonly wroteRangeValues: string;
  readonly clearedRange: string;
  readonly formattedRange: string;
  readonly insertedColumnsCount: string;
  readonly insertedColumnOne?: string;
  readonly insertedColumns: string;
  readonly insertedRowsCount: string;
  readonly insertedRowOne?: string;
  readonly insertedRows: string;
  readonly deletedColumnsCount: string;
  readonly deletedColumnOne?: string;
  readonly deletedColumns: string;
  readonly deletedRowsCount: string;
  readonly deletedRowOneCount?: string;
  readonly deletedRowsPlain: string;
  readonly addedSheet: string;
  readonly deletedSheet: string;
  readonly renamedSheet: string;
  readonly duplicatedSheet: string;
  readonly updatedSheet: string;
  readonly addedChartTitle: string;
  readonly addedChart: string;
  readonly deletedChartTitle: string;
  readonly deletedChart: string;
  readonly updatedChartTitle: string;
  readonly updatedChart: string;
  readonly updatedShape: string;
  readonly addedTextBox: string;
  readonly addedShape: string;
  readonly addedTable: string;
  readonly deletedShape: string;
  readonly editedSpeakerNotes: string;
  readonly addedSlide: string;
  readonly duplicatedSlide: string;
  readonly movedSlide: string;
  readonly deletedSlide: string;
  readonly addedCommentText: string;
  readonly addedComment: string;
  readonly repliedCommentText: string;
  readonly repliedComment: string;
  readonly resolvedComment: string;
  readonly reopenedComment: string;
  readonly deletedComment: string;
  readonly acceptedChange: string;
  readonly rejectedChange: string;
  readonly acceptedAllChanges: string;
  readonly rejectedAllChanges: string;
  readonly updatedTrackChanges: string;
}

const STEP_LOCALES: Record<AddinLocale, OfficeStepLocalePack> = {
  en: {
    showAllSteps: "Show all {count} operations",
    showFewerSteps: "Show fewer",
    loadingSteps: "Loading operations…",
    targetTableRow: "Table {table} · Row {row}",
    targetTable: "Table {index}",
    targetParagraph: "P{index}",
    targetSlide: "Slide {index}",
    targetComment: "Comment {id}",
    targetBlocks: "Blocks #{index}+",
    updatedCells: "Updated {count} cells",
    updatedCellOne: "Updated 1 cell",
    updatedTableCells: "Updated table cells",
    replacedParagraphText: 'Replaced paragraph: "{text}"',
    replacedParagraph: "Replaced paragraph",
    insertedParagraphText: 'Inserted paragraph: "{text}"',
    insertedParagraph: "Inserted paragraph",
    deletedParagraph: "Deleted paragraph",
    addedRows: "Added {count} rows",
    addedRowOne: "Added 1 row",
    addedTableRows: "Added table rows",
    deletedRows: "Deleted {count} rows",
    deletedRowOne: "Deleted 1 row",
    deletedTableRows: "Deleted table rows",
    insertedRowTable: "Inserted {count}-row table",
    insertedTable: "Inserted table",
    replacedCount: 'Replaced "{text}" ({count}×)',
    findReplaceText: 'Find and replace "{text}"',
    findReplace: "Find and replace",
    formattedParagraphStyle: "Formatted paragraph ({style})",
    formattedParagraph: "Formatted paragraph",
    updatedCommentedRange: "Updated commented range",
    replacedDocumentBody: "Replaced document body",
    wroteCells: "Wrote {count} cells",
    wroteCellOne: "Wrote 1 cell",
    wroteFormulas: "Wrote formulas",
    wroteRangeValues: "Wrote range values",
    clearedRange: "Cleared range",
    formattedRange: "Formatted range",
    insertedColumnsCount: "Inserted {count} columns",
    insertedColumnOne: "Inserted 1 column",
    insertedColumns: "Inserted columns",
    insertedRowsCount: "Inserted {count} rows",
    insertedRowOne: "Inserted 1 row",
    insertedRows: "Inserted rows",
    deletedColumnsCount: "Deleted {count} columns",
    deletedColumnOne: "Deleted 1 column",
    deletedColumns: "Deleted columns",
    deletedRowsCount: "Deleted {count} rows",
    deletedRowOneCount: "Deleted 1 row",
    deletedRowsPlain: "Deleted rows",
    addedSheet: "Added sheet",
    deletedSheet: "Deleted sheet",
    renamedSheet: "Renamed sheet",
    duplicatedSheet: "Duplicated sheet",
    updatedSheet: "Updated sheet",
    addedChartTitle: 'Added chart "{title}"',
    addedChart: "Added chart",
    deletedChartTitle: 'Deleted chart "{title}"',
    deletedChart: "Deleted chart",
    updatedChartTitle: 'Updated chart "{title}"',
    updatedChart: "Updated chart",
    updatedShape: "Updated shape",
    addedTextBox: "Added text box",
    addedShape: "Added shape",
    addedTable: "Added table",
    deletedShape: "Deleted shape",
    editedSpeakerNotes: "Edited speaker notes",
    addedSlide: "Added slide",
    duplicatedSlide: "Duplicated slide",
    movedSlide: "Moved slide",
    deletedSlide: "Deleted slide",
    addedCommentText: 'Added comment: "{text}"',
    addedComment: "Added comment",
    repliedCommentText: 'Replied to comment: "{text}"',
    repliedComment: "Replied to comment",
    resolvedComment: "Resolved comment",
    reopenedComment: "Reopened comment",
    deletedComment: "Deleted comment",
    acceptedChange: "Accepted tracked change",
    rejectedChange: "Rejected tracked change",
    acceptedAllChanges: "Accepted all tracked changes",
    rejectedAllChanges: "Rejected all tracked changes",
    updatedTrackChanges: "Updated Track Changes mode",
  },
  zh: {
    showAllSteps: "展开全部 {count} 项操作",
    showFewerSteps: "收起",
    loadingSteps: "正在加载全部操作…",
    targetTableRow: "表格 {table} · 第 {row} 行",
    targetTable: "表格 {index}",
    targetParagraph: "第 {index} 段",
    targetSlide: "第 {index} 页",
    targetComment: "批注 {id}",
    targetBlocks: "第 {index}+ 块",
    updatedCells: "更新了 {count} 个单元格",
    updatedTableCells: "更新了表格单元格",
    replacedParagraphText: "替换段落：“{text}”",
    replacedParagraph: "替换了段落",
    insertedParagraphText: "插入段落：“{text}”",
    insertedParagraph: "插入了段落",
    deletedParagraph: "删除了段落",
    addedRows: "新增了 {count} 行",
    addedTableRows: "新增了表格行",
    deletedRows: "删除了 {count} 行",
    deletedTableRows: "删除了表格行",
    insertedRowTable: "插入了 {count} 行表格",
    insertedTable: "插入了表格",
    replacedCount: "替换“{text}”（{count} 处）",
    findReplaceText: "查找并替换“{text}”",
    findReplace: "查找并替换",
    formattedParagraphStyle: "格式化段落（{style}）",
    formattedParagraph: "格式化了段落",
    updatedCommentedRange: "更新了批注区域",
    replacedDocumentBody: "替换了文档正文",
    wroteCells: "写入了 {count} 个单元格",
    wroteFormulas: "写入了公式",
    wroteRangeValues: "写入了区域数值",
    clearedRange: "清空了区域",
    formattedRange: "格式化了区域",
    insertedColumnsCount: "插入了 {count} 列",
    insertedColumns: "插入了列",
    insertedRowsCount: "插入了 {count} 行",
    insertedRows: "插入了行",
    deletedColumnsCount: "删除了 {count} 列",
    deletedColumns: "删除了列",
    deletedRowsCount: "删除了 {count} 行",
    deletedRowsPlain: "删除了行",
    addedSheet: "新建了工作表",
    deletedSheet: "删除了工作表",
    renamedSheet: "重命名了工作表",
    duplicatedSheet: "复制了工作表",
    updatedSheet: "更新了工作表",
    addedChartTitle: "新建图表“{title}”",
    addedChart: "新建了图表",
    deletedChartTitle: "删除图表“{title}”",
    deletedChart: "删除了图表",
    updatedChartTitle: "更新图表“{title}”",
    updatedChart: "更新了图表",
    updatedShape: "更新了形状",
    addedTextBox: "添加了文本框",
    addedShape: "添加了形状",
    addedTable: "添加了表格",
    deletedShape: "删除了形状",
    editedSpeakerNotes: "编辑了演讲者备注",
    addedSlide: "新增了幻灯片",
    duplicatedSlide: "复制了幻灯片",
    movedSlide: "移动了幻灯片",
    deletedSlide: "删除了幻灯片",
    addedCommentText: "添加批注：“{text}”",
    addedComment: "添加了批注",
    repliedCommentText: "回复批注：“{text}”",
    repliedComment: "回复了批注",
    resolvedComment: "已解决批注",
    reopenedComment: "重新打开了批注",
    deletedComment: "删除了批注",
    acceptedChange: "接受了修订",
    rejectedChange: "拒绝了修订",
    acceptedAllChanges: "接受了全部修订",
    rejectedAllChanges: "拒绝了全部修订",
    updatedTrackChanges: "切换了修订模式",
  },
  ja: {
    showAllSteps: "全 {count} 件の操作を表示",
    showFewerSteps: "折りたたむ",
    loadingSteps: "操作を読み込み中…",
    targetTableRow: "表 {table} · {row} 行目",
    targetTable: "表 {index}",
    targetParagraph: "段落 {index}",
    targetSlide: "スライド {index}",
    targetComment: "コメント {id}",
    targetBlocks: "ブロック #{index}+",
    updatedCells: "{count} 個のセルを更新",
    updatedTableCells: "表のセルを更新",
    replacedParagraphText: "段落を置換：「{text}」",
    replacedParagraph: "段落を置換",
    insertedParagraphText: "段落を挿入：「{text}」",
    insertedParagraph: "段落を挿入",
    deletedParagraph: "段落を削除",
    addedRows: "{count} 行を追加",
    addedTableRows: "表の行を追加",
    deletedRows: "{count} 行を削除",
    deletedTableRows: "表の行を削除",
    insertedRowTable: "{count} 行の表を挿入",
    insertedTable: "表を挿入",
    replacedCount: "「{text}」を置換（{count} 件）",
    findReplaceText: "「{text}」を検索して置換",
    findReplace: "検索と置換",
    formattedParagraphStyle: "段落の書式設定（{style}）",
    formattedParagraph: "段落の書式を設定",
    updatedCommentedRange: "コメント範囲を更新",
    replacedDocumentBody: "文書本文を置換",
    wroteCells: "{count} 個のセルに書き込み",
    wroteFormulas: "数式を書き込み",
    wroteRangeValues: "範囲の値を書き込み",
    clearedRange: "範囲をクリア",
    formattedRange: "範囲の書式を設定",
    insertedColumnsCount: "{count} 列を挿入",
    insertedColumns: "列を挿入",
    insertedRowsCount: "{count} 行を挿入",
    insertedRows: "行を挿入",
    deletedColumnsCount: "{count} 列を削除",
    deletedColumns: "列を削除",
    deletedRowsCount: "{count} 行を削除",
    deletedRowsPlain: "行を削除",
    addedSheet: "シートを追加",
    deletedSheet: "シートを削除",
    renamedSheet: "シート名を変更",
    duplicatedSheet: "シートを複製",
    updatedSheet: "シートを更新",
    addedChartTitle: "グラフ「{title}」を追加",
    addedChart: "グラフを追加",
    deletedChartTitle: "グラフ「{title}」を削除",
    deletedChart: "グラフを削除",
    updatedChartTitle: "グラフ「{title}」を更新",
    updatedChart: "グラフを更新",
    updatedShape: "図形を更新",
    addedTextBox: "テキスト ボックスを追加",
    addedShape: "図形を追加",
    addedTable: "表を追加",
    deletedShape: "図形を削除",
    editedSpeakerNotes: "発表者ノートを編集",
    addedSlide: "スライドを追加",
    duplicatedSlide: "スライドを複製",
    movedSlide: "スライドを移動",
    deletedSlide: "スライドを削除",
    addedCommentText: "コメントを追加：「{text}」",
    addedComment: "コメントを追加",
    repliedCommentText: "コメントに返信：「{text}」",
    repliedComment: "コメントに返信",
    resolvedComment: "コメントを解決",
    reopenedComment: "コメントを再開",
    deletedComment: "コメントを削除",
    acceptedChange: "変更履歴を承諾",
    rejectedChange: "変更履歴を却下",
    acceptedAllChanges: "すべての変更履歴を承諾",
    rejectedAllChanges: "すべての変更履歴を却下",
    updatedTrackChanges: "変更履歴モードを更新",
  },
  ko: {
    showAllSteps: "전체 {count}건 작업 보기",
    showFewerSteps: "간단히 보기",
    loadingSteps: "작업 불러오는 중…",
    targetTableRow: "표 {table} · {row}행",
    targetTable: "표 {index}",
    targetParagraph: "문단 {index}",
    targetSlide: "슬라이드 {index}",
    targetComment: "메모 {id}",
    targetBlocks: "블록 #{index}+",
    updatedCells: "셀 {count}개 업데이트",
    updatedTableCells: "표 셀 업데이트",
    replacedParagraphText: '문단 교체: "{text}"',
    replacedParagraph: "문단 교체",
    insertedParagraphText: '문단 삽입: "{text}"',
    insertedParagraph: "문단 삽입",
    deletedParagraph: "문단 삭제",
    addedRows: "{count}행 추가",
    addedTableRows: "표 행 추가",
    deletedRows: "{count}행 삭제",
    deletedTableRows: "표 행 삭제",
    insertedRowTable: "{count}행 표 삽입",
    insertedTable: "표 삽입",
    replacedCount: '"{text}" 바꾸기 ({count}회)',
    findReplaceText: '"{text}" 찾기 및 바꾸기',
    findReplace: "찾기 및 바꾸기",
    formattedParagraphStyle: "문단 서식 지정 ({style})",
    formattedParagraph: "문단 서식 지정",
    updatedCommentedRange: "메모 범위 업데이트",
    replacedDocumentBody: "문서 본문 교체",
    wroteCells: "셀 {count}개 작성",
    wroteFormulas: "수식 작성",
    wroteRangeValues: "범위 값 작성",
    clearedRange: "범위 지우기",
    formattedRange: "범위 서식 지정",
    insertedColumnsCount: "{count}열 삽입",
    insertedColumns: "열 삽입",
    insertedRowsCount: "{count}행 삽입",
    insertedRows: "행 삽입",
    deletedColumnsCount: "{count}열 삭제",
    deletedColumns: "열 삭제",
    deletedRowsCount: "{count}행 삭제",
    deletedRowsPlain: "행 삭제",
    addedSheet: "시트 추가",
    deletedSheet: "시트 삭제",
    renamedSheet: "시트 이름 변경",
    duplicatedSheet: "시트 복제",
    updatedSheet: "시트 업데이트",
    addedChartTitle: '차트 "{title}" 추가',
    addedChart: "차트 추가",
    deletedChartTitle: '차트 "{title}" 삭제',
    deletedChart: "차트 삭제",
    updatedChartTitle: '차트 "{title}" 업데이트',
    updatedChart: "차트 업데이트",
    updatedShape: "도형 업데이트",
    addedTextBox: "텍스트 상자 추가",
    addedShape: "도형 추가",
    addedTable: "표 추가",
    deletedShape: "도형 삭제",
    editedSpeakerNotes: "발표자 노트 편집",
    addedSlide: "슬라이드 추가",
    duplicatedSlide: "슬라이드 복제",
    movedSlide: "슬라이드 이동",
    deletedSlide: "슬라이드 삭제",
    addedCommentText: '메모 추가: "{text}"',
    addedComment: "메모 추가",
    repliedCommentText: '메모 답글: "{text}"',
    repliedComment: "메모 답글",
    resolvedComment: "메모 해결",
    reopenedComment: "메모 다시 열기",
    deletedComment: "메모 삭제",
    acceptedChange: "변경 내용 적용",
    rejectedChange: "변경 내용 거부",
    acceptedAllChanges: "모든 변경 내용 적용",
    rejectedAllChanges: "모든 변경 내용 거부",
    updatedTrackChanges: "변경 내용 추적 모드 변경",
  },
  de: {
    showAllSteps: "Alle {count} Vorgänge anzeigen",
    showFewerSteps: "Weniger anzeigen",
    loadingSteps: "Vorgänge werden geladen…",
    targetTableRow: "Tabelle {table} · Zeile {row}",
    targetTable: "Tabelle {index}",
    targetParagraph: "Absatz {index}",
    targetSlide: "Folie {index}",
    targetComment: "Kommentar {id}",
    targetBlocks: "Blöcke #{index}+",
    updatedCells: "{count} Zellen aktualisiert",
    updatedCellOne: "1 Zelle aktualisiert",
    updatedTableCells: "Tabellenzellen aktualisiert",
    replacedParagraphText: "Absatz ersetzt: „{text}“",
    replacedParagraph: "Absatz ersetzt",
    insertedParagraphText: "Absatz eingefügt: „{text}“",
    insertedParagraph: "Absatz eingefügt",
    deletedParagraph: "Absatz gelöscht",
    addedRows: "{count} Zeilen hinzugefügt",
    addedRowOne: "1 Zeile hinzugefügt",
    addedTableRows: "Tabellenzeilen hinzugefügt",
    deletedRows: "{count} Zeilen gelöscht",
    deletedRowOne: "1 Zeile gelöscht",
    deletedTableRows: "Tabellenzeilen gelöscht",
    insertedRowTable: "Tabelle mit {count} Zeilen eingefügt",
    insertedTable: "Tabelle eingefügt",
    replacedCount: "„{text}“ ersetzt ({count}×)",
    findReplaceText: "„{text}“ suchen und ersetzen",
    findReplace: "Suchen und ersetzen",
    formattedParagraphStyle: "Absatz formatiert ({style})",
    formattedParagraph: "Absatz formatiert",
    updatedCommentedRange: "Kommentierten Bereich aktualisiert",
    replacedDocumentBody: "Dokumentinhalt ersetzt",
    wroteCells: "{count} Zellen geschrieben",
    wroteCellOne: "1 Zelle geschrieben",
    wroteFormulas: "Formeln geschrieben",
    wroteRangeValues: "Bereichswerte geschrieben",
    clearedRange: "Bereich geleert",
    formattedRange: "Bereich formatiert",
    insertedColumnsCount: "{count} Spalten eingefügt",
    insertedColumnOne: "1 Spalte eingefügt",
    insertedColumns: "Spalten eingefügt",
    insertedRowsCount: "{count} Zeilen eingefügt",
    insertedRowOne: "1 Zeile eingefügt",
    insertedRows: "Zeilen eingefügt",
    deletedColumnsCount: "{count} Spalten gelöscht",
    deletedColumnOne: "1 Spalte gelöscht",
    deletedColumns: "Spalten gelöscht",
    deletedRowsCount: "{count} Zeilen gelöscht",
    deletedRowOneCount: "1 Zeile gelöscht",
    deletedRowsPlain: "Zeilen gelöscht",
    addedSheet: "Blatt hinzugefügt",
    deletedSheet: "Blatt gelöscht",
    renamedSheet: "Blatt umbenannt",
    duplicatedSheet: "Blatt dupliziert",
    updatedSheet: "Blatt aktualisiert",
    addedChartTitle: "Diagramm „{title}“ hinzugefügt",
    addedChart: "Diagramm hinzugefügt",
    deletedChartTitle: "Diagramm „{title}“ gelöscht",
    deletedChart: "Diagramm gelöscht",
    updatedChartTitle: "Diagramm „{title}“ aktualisiert",
    updatedChart: "Diagramm aktualisiert",
    updatedShape: "Form aktualisiert",
    addedTextBox: "Textfeld hinzugefügt",
    addedShape: "Form hinzugefügt",
    addedTable: "Tabelle hinzugefügt",
    deletedShape: "Form gelöscht",
    editedSpeakerNotes: "Sprechernotizen bearbeitet",
    addedSlide: "Folie hinzugefügt",
    duplicatedSlide: "Folie dupliziert",
    movedSlide: "Folie verschoben",
    deletedSlide: "Folie gelöscht",
    addedCommentText: "Kommentar hinzugefügt: „{text}“",
    addedComment: "Kommentar hinzugefügt",
    repliedCommentText: "Auf Kommentar geantwortet: „{text}“",
    repliedComment: "Auf Kommentar geantwortet",
    resolvedComment: "Kommentar erledigt",
    reopenedComment: "Kommentar wieder geöffnet",
    deletedComment: "Kommentar gelöscht",
    acceptedChange: "Änderung angenommen",
    rejectedChange: "Änderung abgelehnt",
    acceptedAllChanges: "Alle Änderungen angenommen",
    rejectedAllChanges: "Alle Änderungen abgelehnt",
    updatedTrackChanges: "Änderungsverfolgung geändert",
  },
  es: {
    showAllSteps: "Mostrar las {count} operaciones",
    showFewerSteps: "Mostrar menos",
    loadingSteps: "Cargando operaciones…",
    targetTableRow: "Tabla {table} · Fila {row}",
    targetTable: "Tabla {index}",
    targetParagraph: "Párrafo {index}",
    targetSlide: "Diapositiva {index}",
    targetComment: "Comentario {id}",
    targetBlocks: "Bloques #{index}+",
    updatedCells: "{count} celdas actualizadas",
    updatedCellOne: "1 celda actualizada",
    updatedTableCells: "Celdas de tabla actualizadas",
    replacedParagraphText: 'Párrafo reemplazado: "{text}"',
    replacedParagraph: "Párrafo reemplazado",
    insertedParagraphText: 'Párrafo insertado: "{text}"',
    insertedParagraph: "Párrafo insertado",
    deletedParagraph: "Párrafo eliminado",
    addedRows: "{count} filas añadidas",
    addedRowOne: "1 fila añadida",
    addedTableRows: "Filas de tabla añadidas",
    deletedRows: "{count} filas eliminadas",
    deletedRowOne: "1 fila eliminada",
    deletedTableRows: "Filas de tabla eliminadas",
    insertedRowTable: "Tabla de {count} filas insertada",
    insertedTable: "Tabla insertada",
    replacedCount: '"{text}" reemplazado ({count}×)',
    findReplaceText: 'Buscar y reemplazar "{text}"',
    findReplace: "Buscar y reemplazar",
    formattedParagraphStyle: "Párrafo formateado ({style})",
    formattedParagraph: "Párrafo formateado",
    updatedCommentedRange: "Rango comentado actualizado",
    replacedDocumentBody: "Cuerpo del documento reemplazado",
    wroteCells: "{count} celdas escritas",
    wroteCellOne: "1 celda escrita",
    wroteFormulas: "Fórmulas escritas",
    wroteRangeValues: "Valores de rango escritos",
    clearedRange: "Rango borrado",
    formattedRange: "Rango formateado",
    insertedColumnsCount: "{count} columnas insertadas",
    insertedColumnOne: "1 columna insertada",
    insertedColumns: "Columnas insertadas",
    insertedRowsCount: "{count} filas insertadas",
    insertedRowOne: "1 fila insertada",
    insertedRows: "Filas insertadas",
    deletedColumnsCount: "{count} columnas eliminadas",
    deletedColumnOne: "1 columna eliminada",
    deletedColumns: "Columnas eliminadas",
    deletedRowsCount: "{count} filas eliminadas",
    deletedRowOneCount: "1 fila eliminada",
    deletedRowsPlain: "Filas eliminadas",
    addedSheet: "Hoja añadida",
    deletedSheet: "Hoja eliminada",
    renamedSheet: "Hoja renombrada",
    duplicatedSheet: "Hoja duplicada",
    updatedSheet: "Hoja actualizada",
    addedChartTitle: 'Gráfico "{title}" añadido',
    addedChart: "Gráfico añadido",
    deletedChartTitle: 'Gráfico "{title}" eliminado',
    deletedChart: "Gráfico eliminado",
    updatedChartTitle: 'Gráfico "{title}" actualizado',
    updatedChart: "Gráfico actualizado",
    updatedShape: "Forma actualizada",
    addedTextBox: "Cuadro de texto añadido",
    addedShape: "Forma añadida",
    addedTable: "Tabla añadida",
    deletedShape: "Forma eliminada",
    editedSpeakerNotes: "Notas del orador editadas",
    addedSlide: "Diapositiva añadida",
    duplicatedSlide: "Diapositiva duplicada",
    movedSlide: "Diapositiva movida",
    deletedSlide: "Diapositiva eliminada",
    addedCommentText: 'Comentario añadido: "{text}"',
    addedComment: "Comentario añadido",
    repliedCommentText: 'Respuesta a comentario: "{text}"',
    repliedComment: "Respuesta a comentario",
    resolvedComment: "Comentario resuelto",
    reopenedComment: "Comentario reabierto",
    deletedComment: "Comentario eliminado",
    acceptedChange: "Cambio aceptado",
    rejectedChange: "Cambio rechazado",
    acceptedAllChanges: "Todos los cambios aceptados",
    rejectedAllChanges: "Todos los cambios rechazados",
    updatedTrackChanges: "Control de cambios actualizado",
  },
  fr: {
    showAllSteps: "Afficher les {count} opérations",
    showFewerSteps: "Afficher moins",
    loadingSteps: "Chargement des opérations…",
    targetTableRow: "Tableau {table} · Ligne {row}",
    targetTable: "Tableau {index}",
    targetParagraph: "Paragraphe {index}",
    targetSlide: "Diapositive {index}",
    targetComment: "Commentaire {id}",
    targetBlocks: "Blocs #{index}+",
    updatedCells: "{count} cellules mises à jour",
    updatedCellOne: "1 cellule mise à jour",
    updatedTableCells: "Cellules du tableau mises à jour",
    replacedParagraphText: "Paragraphe remplacé : « {text} »",
    replacedParagraph: "Paragraphe remplacé",
    insertedParagraphText: "Paragraphe inséré : « {text} »",
    insertedParagraph: "Paragraphe inséré",
    deletedParagraph: "Paragraphe supprimé",
    addedRows: "{count} lignes ajoutées",
    addedRowOne: "1 ligne ajoutée",
    addedTableRows: "Lignes de tableau ajoutées",
    deletedRows: "{count} lignes supprimées",
    deletedRowOne: "1 ligne supprimée",
    deletedTableRows: "Lignes de tableau supprimées",
    insertedRowTable: "Tableau de {count} lignes inséré",
    insertedTable: "Tableau inséré",
    replacedCount: "« {text} » remplacé ({count}×)",
    findReplaceText: "Rechercher et remplacer « {text} »",
    findReplace: "Rechercher et remplacer",
    formattedParagraphStyle: "Paragraphe mis en forme ({style})",
    formattedParagraph: "Paragraphe mis en forme",
    updatedCommentedRange: "Plage commentée mise à jour",
    replacedDocumentBody: "Corps du document remplacé",
    wroteCells: "{count} cellules écrites",
    wroteCellOne: "1 cellule écrite",
    wroteFormulas: "Formules écrites",
    wroteRangeValues: "Valeurs de plage écrites",
    clearedRange: "Plage effacée",
    formattedRange: "Plage mise en forme",
    insertedColumnsCount: "{count} colonnes insérées",
    insertedColumnOne: "1 colonne insérée",
    insertedColumns: "Colonnes insérées",
    insertedRowsCount: "{count} lignes insérées",
    insertedRowOne: "1 ligne insérée",
    insertedRows: "Lignes insérées",
    deletedColumnsCount: "{count} colonnes supprimées",
    deletedColumnOne: "1 colonne supprimée",
    deletedColumns: "Colonnes supprimées",
    deletedRowsCount: "{count} lignes supprimées",
    deletedRowOneCount: "1 ligne supprimée",
    deletedRowsPlain: "Lignes supprimées",
    addedSheet: "Feuille ajoutée",
    deletedSheet: "Feuille supprimée",
    renamedSheet: "Feuille renommée",
    duplicatedSheet: "Feuille dupliquée",
    updatedSheet: "Feuille mise à jour",
    addedChartTitle: "Graphique « {title} » ajouté",
    addedChart: "Graphique ajouté",
    deletedChartTitle: "Graphique « {title} » supprimé",
    deletedChart: "Graphique supprimé",
    updatedChartTitle: "Graphique « {title} » mis à jour",
    updatedChart: "Graphique mis à jour",
    updatedShape: "Forme mise à jour",
    addedTextBox: "Zone de texte ajoutée",
    addedShape: "Forme ajoutée",
    addedTable: "Tableau ajouté",
    deletedShape: "Forme supprimée",
    editedSpeakerNotes: "Notes de présentation modifiées",
    addedSlide: "Diapositive ajoutée",
    duplicatedSlide: "Diapositive dupliquée",
    movedSlide: "Diapositive déplacée",
    deletedSlide: "Diapositive supprimée",
    addedCommentText: "Commentaire ajouté : « {text} »",
    addedComment: "Commentaire ajouté",
    repliedCommentText: "Réponse au commentaire : « {text} »",
    repliedComment: "Réponse au commentaire",
    resolvedComment: "Commentaire résolu",
    reopenedComment: "Commentaire rouvert",
    deletedComment: "Commentaire supprimé",
    acceptedChange: "Modification acceptée",
    rejectedChange: "Modification refusée",
    acceptedAllChanges: "Toutes les modifications acceptées",
    rejectedAllChanges: "Toutes les modifications refusées",
    updatedTrackChanges: "Mode Suivi des modifications mis à jour",
  },
  "pt-BR": {
    showAllSteps: "Mostrar todas as {count} operações",
    showFewerSteps: "Mostrar menos",
    loadingSteps: "Carregando operações…",
    targetTableRow: "Tabela {table} · Linha {row}",
    targetTable: "Tabela {index}",
    targetParagraph: "Parágrafo {index}",
    targetSlide: "Slide {index}",
    targetComment: "Comentário {id}",
    targetBlocks: "Blocos #{index}+",
    updatedCells: "{count} células atualizadas",
    updatedCellOne: "1 célula atualizada",
    updatedTableCells: "Células da tabela atualizadas",
    replacedParagraphText: 'Parágrafo substituído: "{text}"',
    replacedParagraph: "Parágrafo substituído",
    insertedParagraphText: 'Parágrafo inserido: "{text}"',
    insertedParagraph: "Parágrafo inserido",
    deletedParagraph: "Parágrafo excluído",
    addedRows: "{count} linhas adicionadas",
    addedRowOne: "1 linha adicionada",
    addedTableRows: "Linhas da tabela adicionadas",
    deletedRows: "{count} linhas excluídas",
    deletedRowOne: "1 linha excluída",
    deletedTableRows: "Linhas da tabela excluídas",
    insertedRowTable: "Tabela de {count} linhas inserida",
    insertedTable: "Tabela inserida",
    replacedCount: '"{text}" substituído ({count}×)',
    findReplaceText: 'Localizar e substituir "{text}"',
    findReplace: "Localizar e substituir",
    formattedParagraphStyle: "Parágrafo formatado ({style})",
    formattedParagraph: "Parágrafo formatado",
    updatedCommentedRange: "Intervalo comentado atualizado",
    replacedDocumentBody: "Corpo do documento substituído",
    wroteCells: "{count} células gravadas",
    wroteCellOne: "1 célula gravada",
    wroteFormulas: "Fórmulas gravadas",
    wroteRangeValues: "Valores de intervalo gravados",
    clearedRange: "Intervalo limpo",
    formattedRange: "Intervalo formatado",
    insertedColumnsCount: "{count} colunas inseridas",
    insertedColumnOne: "1 coluna inserida",
    insertedColumns: "Colunas inseridas",
    insertedRowsCount: "{count} linhas inseridas",
    insertedRowOne: "1 linha inserida",
    insertedRows: "Linhas inseridas",
    deletedColumnsCount: "{count} colunas excluídas",
    deletedColumnOne: "1 coluna excluída",
    deletedColumns: "Colunas excluídas",
    deletedRowsCount: "{count} linhas excluídas",
    deletedRowOneCount: "1 linha excluída",
    deletedRowsPlain: "Linhas excluídas",
    addedSheet: "Planilha adicionada",
    deletedSheet: "Planilha excluída",
    renamedSheet: "Planilha renomeada",
    duplicatedSheet: "Planilha duplicada",
    updatedSheet: "Planilha atualizada",
    addedChartTitle: 'Gráfico "{title}" adicionado',
    addedChart: "Gráfico adicionado",
    deletedChartTitle: 'Gráfico "{title}" excluído',
    deletedChart: "Gráfico excluído",
    updatedChartTitle: 'Gráfico "{title}" atualizado',
    updatedChart: "Gráfico atualizado",
    updatedShape: "Forma atualizada",
    addedTextBox: "Caixa de texto adicionada",
    addedShape: "Forma adicionada",
    addedTable: "Tabela adicionada",
    deletedShape: "Forma excluída",
    editedSpeakerNotes: "Anotações do apresentador editadas",
    addedSlide: "Slide adicionado",
    duplicatedSlide: "Slide duplicado",
    movedSlide: "Slide movido",
    deletedSlide: "Slide excluído",
    addedCommentText: 'Comentário adicionado: "{text}"',
    addedComment: "Comentário adicionado",
    repliedCommentText: 'Resposta ao comentário: "{text}"',
    repliedComment: "Resposta ao comentário",
    resolvedComment: "Comentário resolvido",
    reopenedComment: "Comentário reaberto",
    deletedComment: "Comentário excluído",
    acceptedChange: "Alteração aceita",
    rejectedChange: "Alteração rejeitada",
    acceptedAllChanges: "Todas as alterações aceitas",
    rejectedAllChanges: "Todas as alterações rejeitadas",
    updatedTrackChanges: "Controlar Alterações atualizado",
  },
  ru: {
    showAllSteps: "Показать все операции ({count})",
    showFewerSteps: "Свернуть",
    loadingSteps: "Загрузка операций…",
    targetTableRow: "Таблица {table} · Строка {row}",
    targetTable: "Таблица {index}",
    targetParagraph: "Абзац {index}",
    targetSlide: "Слайд {index}",
    targetComment: "Комментарий {id}",
    targetBlocks: "Блоки #{index}+",
    updatedCells: "Обновлено ячеек: {count}",
    updatedTableCells: "Обновлены ячейки таблицы",
    replacedParagraphText: "Заменён абзац: «{text}»",
    replacedParagraph: "Заменён абзац",
    insertedParagraphText: "Вставлен абзац: «{text}»",
    insertedParagraph: "Вставлен абзац",
    deletedParagraph: "Удалён абзац",
    addedRows: "Добавлено строк: {count}",
    addedTableRows: "Добавлены строки таблицы",
    deletedRows: "Удалено строк: {count}",
    deletedTableRows: "Удалены строки таблицы",
    insertedRowTable: "Вставлена таблица ({count} строк)",
    insertedTable: "Вставлена таблица",
    replacedCount: "Заменено «{text}» ({count}×)",
    findReplaceText: "Найти и заменить «{text}»",
    findReplace: "Найти и заменить",
    formattedParagraphStyle: "Отформатирован абзац ({style})",
    formattedParagraph: "Отформатирован абзац",
    updatedCommentedRange: "Обновлён диапазон комментария",
    replacedDocumentBody: "Заменён текст документа",
    wroteCells: "Записано ячеек: {count}",
    wroteFormulas: "Записаны формулы",
    wroteRangeValues: "Записаны значения диапазона",
    clearedRange: "Очищен диапазон",
    formattedRange: "Отформатирован диапазон",
    insertedColumnsCount: "Вставлено столбцов: {count}",
    insertedColumns: "Вставлены столбцы",
    insertedRowsCount: "Вставлено строк: {count}",
    insertedRows: "Вставлены строки",
    deletedColumnsCount: "Удалено столбцов: {count}",
    deletedColumns: "Удалены столбцы",
    deletedRowsCount: "Удалено строк: {count}",
    deletedRowsPlain: "Удалены строки",
    addedSheet: "Добавлен лист",
    deletedSheet: "Удалён лист",
    renamedSheet: "Переименован лист",
    duplicatedSheet: "Скопирован лист",
    updatedSheet: "Обновлён лист",
    addedChartTitle: "Добавлена диаграмма «{title}»",
    addedChart: "Добавлена диаграмма",
    deletedChartTitle: "Удалена диаграмма «{title}»",
    deletedChart: "Удалена диаграмма",
    updatedChartTitle: "Обновлена диаграмма «{title}»",
    updatedChart: "Обновлена диаграмма",
    updatedShape: "Обновлена фигура",
    addedTextBox: "Добавлено текстовое поле",
    addedShape: "Добавлена фигура",
    addedTable: "Добавлена таблица",
    deletedShape: "Удалена фигура",
    editedSpeakerNotes: "Изменены заметки докладчика",
    addedSlide: "Добавлен слайд",
    duplicatedSlide: "Скопирован слайд",
    movedSlide: "Перемещён слайд",
    deletedSlide: "Удалён слайд",
    addedCommentText: "Добавлен комментарий: «{text}»",
    addedComment: "Добавлен комментарий",
    repliedCommentText: "Ответ на комментарий: «{text}»",
    repliedComment: "Ответ на комментарий",
    resolvedComment: "Комментарий решён",
    reopenedComment: "Комментарий открыт повторно",
    deletedComment: "Комментарий удалён",
    acceptedChange: "Исправление принято",
    rejectedChange: "Исправление отклонено",
    acceptedAllChanges: "Все исправления приняты",
    rejectedAllChanges: "Все исправления отклонены",
    updatedTrackChanges: "Обновлён режим исправлений",
  },
  sv: {
    showAllSteps: "Visa alla {count} åtgärder",
    showFewerSteps: "Visa färre",
    loadingSteps: "Läser in åtgärder…",
    targetTableRow: "Tabell {table} · Rad {row}",
    targetTable: "Tabell {index}",
    targetParagraph: "Stycke {index}",
    targetSlide: "Bild {index}",
    targetComment: "Kommentar {id}",
    targetBlocks: "Block #{index}+",
    updatedCells: "Uppdaterade {count} celler",
    updatedCellOne: "Uppdaterade 1 cell",
    updatedTableCells: "Uppdaterade tabellceller",
    replacedParagraphText: 'Ersatte stycke: "{text}"',
    replacedParagraph: "Ersatte stycke",
    insertedParagraphText: 'Infogade stycke: "{text}"',
    insertedParagraph: "Infogade stycke",
    deletedParagraph: "Tog bort stycke",
    addedRows: "Lade till {count} rader",
    addedRowOne: "Lade till 1 rad",
    addedTableRows: "Lade till tabellrader",
    deletedRows: "Tog bort {count} rader",
    deletedRowOne: "Tog bort 1 rad",
    deletedTableRows: "Tog bort tabellrader",
    insertedRowTable: "Infogade tabell med {count} rader",
    insertedTable: "Infogade tabell",
    replacedCount: 'Ersatte "{text}" ({count}×)',
    findReplaceText: 'Sök och ersätt "{text}"',
    findReplace: "Sök och ersätt",
    formattedParagraphStyle: "Formaterade stycke ({style})",
    formattedParagraph: "Formaterade stycke",
    updatedCommentedRange: "Uppdaterade kommenterat område",
    replacedDocumentBody: "Ersatte dokumentets brödtext",
    wroteCells: "Skrev {count} celler",
    wroteCellOne: "Skrev 1 cell",
    wroteFormulas: "Skrev formler",
    wroteRangeValues: "Skrev områdesvärden",
    clearedRange: "Rensade område",
    formattedRange: "Formaterade område",
    insertedColumnsCount: "Infogade {count} kolumner",
    insertedColumnOne: "Infogade 1 kolumn",
    insertedColumns: "Infogade kolumner",
    insertedRowsCount: "Infogade {count} rader",
    insertedRowOne: "Infogade 1 rad",
    insertedRows: "Infogade rader",
    deletedColumnsCount: "Tog bort {count} kolumner",
    deletedColumnOne: "Tog bort 1 kolumn",
    deletedColumns: "Tog bort kolumner",
    deletedRowsCount: "Tog bort {count} rader",
    deletedRowOneCount: "Tog bort 1 rad",
    deletedRowsPlain: "Tog bort rader",
    addedSheet: "Lade till blad",
    deletedSheet: "Tog bort blad",
    renamedSheet: "Bytte namn på blad",
    duplicatedSheet: "Duplicerade blad",
    updatedSheet: "Uppdaterade blad",
    addedChartTitle: 'Lade till diagram "{title}"',
    addedChart: "Lade till diagram",
    deletedChartTitle: 'Tog bort diagram "{title}"',
    deletedChart: "Tog bort diagram",
    updatedChartTitle: 'Uppdaterade diagram "{title}"',
    updatedChart: "Uppdaterade diagram",
    updatedShape: "Uppdaterade form",
    addedTextBox: "Lade till textruta",
    addedShape: "Lade till form",
    addedTable: "Lade till tabell",
    deletedShape: "Tog bort form",
    editedSpeakerNotes: "Redigerade stödanteckningar",
    addedSlide: "Lade till bild",
    duplicatedSlide: "Duplicerade bild",
    movedSlide: "Flyttade bild",
    deletedSlide: "Tog bort bild",
    addedCommentText: 'Lade till kommentar: "{text}"',
    addedComment: "Lade till kommentar",
    repliedCommentText: 'Svarade på kommentar: "{text}"',
    repliedComment: "Svarade på kommentar",
    resolvedComment: "Löste kommentar",
    reopenedComment: "Öppnade kommentar igen",
    deletedComment: "Tog bort kommentar",
    acceptedChange: "Accepterade ändring",
    rejectedChange: "Avvisade ändring",
    acceptedAllChanges: "Accepterade alla ändringar",
    rejectedAllChanges: "Avvisade alla ändringar",
    updatedTrackChanges: "Uppdaterade spåra ändringar",
  },
};

function legacyQuotedText(summary: string, prefixes: ReadonlyArray<string>): string | undefined {
  for (const prefix of prefixes) {
    if (summary.startsWith(prefix) && summary.endsWith('"') && summary.length > prefix.length + 1) {
      return summary.slice(prefix.length, -1);
    }
  }
  return undefined;
}

function legacyFindReplaceText(summary: string): string | undefined {
  const replacedMatch = /^Replaced "(.+)"(?: \(\d+×\))?$/.exec(summary);
  if (replacedMatch?.[1]) return replacedMatch[1];
  const findMatch = /^Find & replace "(.+)"$/.exec(summary);
  if (findMatch?.[1]) return findMatch[1];
  return undefined;
}

function legacyFormattedStyle(summary: string): string | undefined {
  const match = /^Formatted paragraph \((.+)\)$/.exec(summary);
  return match?.[1];
}

function legacyChartMeta(summary: string): {
  readonly action?: string;
  readonly title?: string;
} {
  const match = /^([a-z_]+) chart(?: "(.+)")?$/i.exec(summary);
  if (!match) return {};
  return {
    ...(match[1] ? { action: match[1].toLowerCase() } : {}),
    ...(match[2] ? { title: match[2] } : {}),
  };
}

function formatCount(count: number, pluralTemplate: string, singularTemplate?: string): string {
  if (count === 1 && singularTemplate) return singularTemplate;
  return pluralTemplate.replace("{count}", String(count));
}

export function getAddinStepExpansionLabels(locale: AddinLocale): {
  readonly showAllSteps: (count: number) => string;
  readonly showFewerSteps: string;
  readonly loadingSteps: string;
} {
  const pack = STEP_LOCALES[locale] ?? STEP_LOCALES.en;
  return {
    showAllSteps: (count) => pack.showAllSteps.replace("{count}", String(count)),
    showFewerSteps: pack.showFewerSteps,
    loadingSteps: pack.loadingSteps,
  };
}

export function formatAddinOfficeTargetLabel(targetLabel: string, locale: AddinLocale): string {
  const pack = STEP_LOCALES[locale] ?? STEP_LOCALES.en;
  const tableRowMatch = /^Table (\d+) · Row (\d+)$/.exec(targetLabel);
  if (tableRowMatch?.[1] && tableRowMatch[2]) {
    return pack.targetTableRow
      .replace("{table}", tableRowMatch[1])
      .replace("{row}", tableRowMatch[2]);
  }
  const tableMatch = /^Table (\d+)$/.exec(targetLabel);
  if (tableMatch?.[1]) {
    return pack.targetTable.replace("{index}", tableMatch[1]);
  }
  const paragraphMatch = /^(?:P|Paragraph )(\d+)$/.exec(targetLabel);
  if (paragraphMatch?.[1]) {
    return pack.targetParagraph.replace("{index}", paragraphMatch[1]);
  }
  const slideMatch = /^Slide (\d+)$/.exec(targetLabel);
  if (slideMatch?.[1]) {
    return pack.targetSlide.replace("{index}", slideMatch[1]);
  }
  const commentMatch = /^Comment (.+)$/.exec(targetLabel);
  if (commentMatch?.[1]) {
    return pack.targetComment.replace("{id}", commentMatch[1]);
  }
  const blocksMatch = /^Blocks #(\d+)\+$/.exec(targetLabel);
  if (blocksMatch?.[1]) {
    return pack.targetBlocks.replace("{index}", blocksMatch[1]);
  }
  return targetLabel;
}

export function formatAddinOfficeStep(
  step: CompactOfficeOperationStep,
  locale: AddinLocale,
): string {
  const pack = STEP_LOCALES[locale] ?? STEP_LOCALES.en;
  const count = step.affectedCount;
  const textPreview = step.textPreview;
  const secondary = step.secondaryLabel;

  switch (step.op) {
    case "update_table_cells":
      return count !== undefined
        ? formatCount(count, pack.updatedCells, pack.updatedCellOne)
        : pack.updatedTableCells;

    case "replace_paragraph": {
      const text = textPreview ?? legacyQuotedText(step.summary, ['Replaced text: "']);
      return text ? pack.replacedParagraphText.replace("{text}", text) : pack.replacedParagraph;
    }

    case "insert_paragraph": {
      const text = textPreview ?? legacyQuotedText(step.summary, ['Inserted paragraph: "']);
      return text ? pack.insertedParagraphText.replace("{text}", text) : pack.insertedParagraph;
    }

    case "delete_paragraph":
      return pack.deletedParagraph;

    case "add_table_rows":
      return count !== undefined
        ? formatCount(count, pack.addedRows, pack.addedRowOne)
        : pack.addedTableRows;

    case "delete_table_rows":
      return count !== undefined
        ? formatCount(count, pack.deletedRows, pack.deletedRowOne)
        : pack.deletedTableRows;

    case "insert_table":
      return count !== undefined
        ? pack.insertedRowTable.replace("{count}", String(count))
        : pack.insertedTable;

    case "find_replace": {
      const text = textPreview ?? legacyFindReplaceText(step.summary);
      if (text && count !== undefined) {
        return pack.replacedCount.replace("{text}", text).replace("{count}", String(count));
      }
      if (text) return pack.findReplaceText.replace("{text}", text);
      return pack.findReplace;
    }

    case "format_paragraph": {
      const style = secondary ?? legacyFormattedStyle(step.summary);
      return style
        ? pack.formattedParagraphStyle.replace("{style}", style)
        : pack.formattedParagraph;
    }

    case "replace_comment_anchor":
      return pack.updatedCommentedRange;

    case "replace_body":
      return pack.replacedDocumentBody;

    case "write_range":
      if (count !== undefined) {
        return formatCount(count, pack.wroteCells, pack.wroteCellOne);
      }
      return secondary === "formulas" || step.summary === "Wrote formulas"
        ? pack.wroteFormulas
        : pack.wroteRangeValues;

    case "clear_range":
      return pack.clearedRange;

    case "format_range":
      return pack.formattedRange;

    case "insert_rows_columns": {
      const isColumns = secondary === "columns" || step.summary.endsWith("columns");
      if (isColumns) {
        return count !== undefined
          ? formatCount(count, pack.insertedColumnsCount, pack.insertedColumnOne)
          : pack.insertedColumns;
      }
      return count !== undefined
        ? formatCount(count, pack.insertedRowsCount, pack.insertedRowOne)
        : pack.insertedRows;
    }

    case "delete_rows_columns": {
      const isColumns = secondary === "columns" || step.summary.endsWith("columns");
      if (isColumns) {
        return count !== undefined
          ? formatCount(count, pack.deletedColumnsCount, pack.deletedColumnOne)
          : pack.deletedColumns;
      }
      return count !== undefined
        ? formatCount(count, pack.deletedRowsCount, pack.deletedRowOneCount)
        : pack.deletedRowsPlain;
    }

    case "manage_sheet": {
      const action = (secondary ?? step.summary.replace(/^Sheet\s+/i, "")).toLowerCase();
      if (action === "add" || action === "create") return pack.addedSheet;
      if (action === "delete" || action === "remove") return pack.deletedSheet;
      if (action === "rename") return pack.renamedSheet;
      if (action === "copy" || action === "duplicate") return pack.duplicatedSheet;
      return pack.updatedSheet;
    }

    case "manage_chart": {
      const legacy = legacyChartMeta(step.summary);
      const action = (secondary ?? legacy.action ?? "update").toLowerCase();
      const title = textPreview ?? legacy.title;
      if (action === "add" || action === "create") {
        return title ? pack.addedChartTitle.replace("{title}", title) : pack.addedChart;
      }
      if (action === "delete" || action === "remove") {
        return title ? pack.deletedChartTitle.replace("{title}", title) : pack.deletedChart;
      }
      return title ? pack.updatedChartTitle.replace("{title}", title) : pack.updatedChart;
    }

    case "update_shape":
      return pack.updatedShape;

    case "add_textbox":
      return pack.addedTextBox;

    case "add_shape":
      return pack.addedShape;

    case "add_table":
      return pack.addedTable;

    case "delete_shape":
      return pack.deletedShape;

    case "edit_notes":
      return pack.editedSpeakerNotes;

    case "add_slide":
      return pack.addedSlide;

    case "duplicate_slide":
      return pack.duplicatedSlide;

    case "move_slide":
      return pack.movedSlide;

    case "delete_slide":
      return pack.deletedSlide;

    case "add_comment": {
      const text = textPreview ?? legacyQuotedText(step.summary, ['add comment: "']);
      return text ? pack.addedCommentText.replace("{text}", text) : pack.addedComment;
    }

    case "reply_comment": {
      const text = textPreview ?? legacyQuotedText(step.summary, ['reply comment: "']);
      return text ? pack.repliedCommentText.replace("{text}", text) : pack.repliedComment;
    }

    case "resolve_comment":
      return pack.resolvedComment;

    case "reopen_comment":
      return pack.reopenedComment;

    case "delete_comment":
      return pack.deletedComment;

    case "accept_change":
      return pack.acceptedChange;

    case "reject_change":
      return pack.rejectedChange;

    case "accept_all_changes":
      return pack.acceptedAllChanges;

    case "reject_all_changes":
      return pack.rejectedAllChanges;

    case "set_track_changes":
      return pack.updatedTrackChanges;

    case "execute_script":
      return textPreview ?? step.summary;

    default:
      return step.summary;
  }
}
