declare module "vscode" {
  export interface Disposable {
    dispose(): unknown;
  }

  export type Event<T> = (
    listener: (e: T) => unknown,
    thisArgs?: unknown,
    disposables?: Array<Disposable>,
  ) => Disposable;

  export interface CancellationToken {
    readonly isCancellationRequested: boolean;
    readonly onCancellationRequested: Event<unknown>;
  }

  export interface Uri {
    readonly scheme: string;
    readonly authority: string;
    readonly path: string;
    readonly query: string;
    readonly fragment: string;
    readonly fsPath: string;
    toString(skipEncoding?: boolean): string;
    with(change: {
      scheme?: string;
      authority?: string;
      path?: string;
      query?: string;
      fragment?: string;
    }): Uri;
  }

  export namespace Uri {
    export function file(path: string): Uri;
    export function parse(value: string, strict?: boolean): Uri;
    export function joinPath(base: Uri, ...pathSegments: ReadonlyArray<string>): Uri;
  }

  export class Position {
    readonly line: number;
    readonly character: number;
    constructor(line: number, character: number);
  }

  export class Range {
    readonly start: Position;
    readonly end: Position;
    readonly isEmpty: boolean;
    constructor(start: Position, end: Position);
    constructor(startLine: number, startCharacter: number, endLine: number, endCharacter: number);
  }

  export class Selection extends Range {
    readonly anchor: Position;
    readonly active: Position;
    constructor(anchor: Position, active: Position);
  }

  export enum ViewColumn {
    Active = -1,
    Beside = -2,
    One = 1,
    Two = 2,
    Three = 3,
  }

  export enum StatusBarAlignment {
    Left = 1,
    Right = 2,
  }

  export enum TextEditorRevealType {
    Default = 0,
    InCenter = 1,
    InCenterIfOutsideViewport = 2,
    AtTop = 3,
  }

  export interface TextDocument {
    readonly uri: Uri;
    readonly fileName: string;
    readonly languageId: string;
    readonly isUntitled: boolean;
    readonly lineCount: number;
    getText(range?: Range): string;
  }

  export interface TextEditorEdit {
    insert(location: Position, value: string): void;
    replace(location: Position | Range | Selection, value: string): void;
  }

  export interface TextEditor {
    readonly document: TextDocument;
    selection: Selection;
    readonly selections: ReadonlyArray<Selection>;
    edit(callback: (editBuilder: TextEditorEdit) => void): Thenable<boolean>;
    revealRange(range: Range, revealType?: TextEditorRevealType): void;
  }

  export interface WorkspaceFolder {
    readonly uri: Uri;
    readonly name: string;
    readonly index: number;
  }

  export interface WorkspaceConfiguration {
    get<T>(section: string): T | undefined;
    get<T>(section: string, defaultValue: T): T;
    update(section: string, value: unknown, configurationTarget?: boolean): Thenable<void>;
  }

  export interface ConfigurationChangeEvent {
    affectsConfiguration(section: string): boolean;
  }

  export interface SecretStorage {
    get(key: string): Thenable<string | undefined>;
    store(key: string, value: string): Thenable<void>;
    delete(key: string): Thenable<void>;
    readonly onDidChange: Event<{ readonly key: string }>;
  }

  export interface Memento {
    get<T>(key: string): T | undefined;
    get<T>(key: string, defaultValue: T): T;
    update(key: string, value: unknown): Thenable<void>;
  }

  export interface ExtensionContext {
    readonly subscriptions: Array<Disposable>;
    readonly workspaceState: Memento;
    readonly globalState: Memento;
    readonly secrets: SecretStorage;
    readonly extensionUri: Uri;
    readonly extensionPath: string;
  }

  export interface WebviewOptions {
    readonly enableScripts?: boolean;
    readonly localResourceRoots?: ReadonlyArray<Uri>;
  }

  export interface WebviewPanelOptions {
    readonly enableFindWidget?: boolean;
    readonly retainContextWhenHidden?: boolean;
  }

  export interface Webview {
    options: WebviewOptions;
    html: string;
    readonly cspSource: string;
    readonly onDidReceiveMessage: Event<unknown>;
    postMessage(message: unknown): Thenable<boolean>;
    asWebviewUri(localResource: Uri): Uri;
  }

  export interface WebviewView {
    readonly viewType: string;
    readonly webview: Webview;
    title?: string;
    description?: string;
    readonly visible: boolean;
    readonly onDidDispose: Event<void>;
    readonly onDidChangeVisibility: Event<void>;
    show(preserveFocus?: boolean): void;
  }

  export interface WebviewViewResolveContext<T = unknown> {
    readonly state: T | undefined;
  }

  export interface WebviewViewProvider {
    resolveWebviewView(
      webviewView: WebviewView,
      context: WebviewViewResolveContext,
      token: CancellationToken,
    ): Thenable<void> | void;
  }

  export interface WebviewPanel {
    readonly viewType: string;
    title: string;
    iconPath?: Uri | { readonly light: Uri; readonly dark: Uri };
    readonly webview: Webview;
    readonly active: boolean;
    readonly visible: boolean;
    readonly viewColumn?: ViewColumn;
    readonly onDidDispose: Event<void>;
    readonly onDidChangeViewState: Event<{ readonly webviewPanel: WebviewPanel }>;
    reveal(viewColumn?: ViewColumn, preserveFocus?: boolean): void;
    dispose(): void;
  }

  export interface WebviewPanelSerializer<T = unknown> {
    deserializeWebviewPanel(webviewPanel: WebviewPanel, state: T): Thenable<void>;
  }

  export interface StatusBarItem extends Disposable {
    text: string;
    tooltip?: string;
    command?: string;
    show(): void;
    hide(): void;
  }

  export interface QuickPickItem {
    readonly label: string;
    readonly description?: string;
    readonly detail?: string;
    readonly picked?: boolean;
  }

  export interface InputBoxOptions {
    readonly title?: string;
    readonly prompt?: string;
    readonly placeHolder?: string;
    readonly value?: string;
    readonly password?: boolean;
    readonly ignoreFocusOut?: boolean;
  }

  export interface OpenDialogOptions {
    readonly canSelectFiles?: boolean;
    readonly canSelectFolders?: boolean;
    readonly canSelectMany?: boolean;
    readonly defaultUri?: Uri;
    readonly openLabel?: string;
  }

  export interface OutputChannel extends Disposable {
    appendLine(value: string): void;
    show(preserveFocus?: boolean): void;
  }

  export namespace window {
    export const activeTextEditor: TextEditor | undefined;
    export const visibleTextEditors: ReadonlyArray<TextEditor>;
    export const onDidChangeActiveTextEditor: Event<TextEditor | undefined>;
    export const onDidChangeTextEditorSelection: Event<{
      readonly textEditor: TextEditor;
      readonly selections: ReadonlyArray<Selection>;
    }>;

    export function registerWebviewViewProvider(
      viewId: string,
      provider: WebviewViewProvider,
      options?: { readonly webviewOptions?: { readonly retainContextWhenHidden?: boolean } },
    ): Disposable;

    export function registerWebviewPanelSerializer(
      viewType: string,
      serializer: WebviewPanelSerializer,
    ): Disposable;

    export function createWebviewPanel(
      viewType: string,
      title: string,
      showOptions:
        | ViewColumn
        | { readonly viewColumn: ViewColumn; readonly preserveFocus?: boolean },
      options?: WebviewPanelOptions & WebviewOptions,
    ): WebviewPanel;

    export function createStatusBarItem(
      alignment?: StatusBarAlignment,
      priority?: number,
    ): StatusBarItem;

    export function createOutputChannel(name: string): OutputChannel;

    export function showTextDocument(
      document: TextDocument,
      options?: {
        readonly viewColumn?: ViewColumn;
        readonly selection?: Range;
        readonly preserveFocus?: boolean;
        readonly preview?: boolean;
      },
    ): Thenable<TextEditor>;

    export function showInformationMessage<T extends string>(
      message: string,
      ...items: ReadonlyArray<T>
    ): Thenable<T | undefined>;
    export function showWarningMessage<T extends string>(
      message: string,
      ...items: ReadonlyArray<T>
    ): Thenable<T | undefined>;
    export function showWarningMessage<T extends string>(
      message: string,
      options: { readonly modal?: boolean; readonly detail?: string },
      ...items: ReadonlyArray<T>
    ): Thenable<T | undefined>;
    export function showErrorMessage<T extends string>(
      message: string,
      ...items: ReadonlyArray<T>
    ): Thenable<T | undefined>;

    export function showQuickPick<T extends QuickPickItem>(
      items: ReadonlyArray<T>,
      options?: { readonly title?: string; readonly placeHolder?: string },
    ): Thenable<T | undefined>;

    export function showInputBox(options?: InputBoxOptions): Thenable<string | undefined>;

    export function showOpenDialog(options?: OpenDialogOptions): Thenable<Array<Uri> | undefined>;
  }

  export namespace workspace {
    export const workspaceFolders: ReadonlyArray<WorkspaceFolder> | undefined;
    export const textDocuments: ReadonlyArray<TextDocument>;
    export const onDidChangeConfiguration: Event<ConfigurationChangeEvent>;
    export const onDidChangeWorkspaceFolders: Event<unknown>;
    export const onDidCloseTextDocument: Event<TextDocument>;

    export function getConfiguration(section?: string): WorkspaceConfiguration;
    export function openTextDocument(uri: Uri): Thenable<TextDocument>;
    export function findFiles(
      include: string,
      exclude?: string | null,
      maxResults?: number,
      token?: CancellationToken,
    ): Thenable<Array<Uri>>;
    export function asRelativePath(
      pathOrUri: string | Uri,
      includeWorkspaceFolder?: boolean,
    ): string;
  }

  export namespace commands {
    export function registerCommand(
      command: string,
      callback: (...args: ReadonlyArray<unknown>) => unknown,
    ): Disposable;
    export function executeCommand<T = unknown>(
      command: string,
      ...rest: ReadonlyArray<unknown>
    ): Thenable<T>;
  }

  export namespace env {
    export const language: string;
    export const clipboard: {
      writeText(value: string): Thenable<void>;
      readText(): Thenable<string>;
    };
    export function openExternal(target: Uri): Thenable<boolean>;
  }
}
