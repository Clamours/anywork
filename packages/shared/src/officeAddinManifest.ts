export const OFFICE_ADDIN_ID = "9e273ce5-7358-4733-bf62-e05bdb9983ea";
export const OFFICE_ADDIN_VERSION = "1.0.0.0";
export const OFFICE_ADDIN_DISPLAY_NAME = "AnyWork";
export const OFFICE_ADDIN_MANIFEST_FILENAME = "anywork-office.xml";
export const OFFICE_ADDIN_DEFAULT_LOCAL_HTTPS_PORT = 3775;

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "[::1]";
}

export function normalizeOfficeAddinBaseUrl(
  rawUrl: string,
  options?: { readonly allowInsecureLoopback?: boolean },
): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid Office add-in base URL: ${rawUrl}`);
  }
  const isHttps = parsed.protocol === "https:";
  const isAllowedLoopbackHttp =
    options?.allowInsecureLoopback === true &&
    parsed.protocol === "http:" &&
    isLoopbackHost(parsed.hostname);
  if (!isHttps && !isAllowedLoopbackHttp) {
    throw new Error(
      `Microsoft Office add-ins require an https:// origin (received ${parsed.protocol}//${parsed.host}).`,
    );
  }
  parsed.search = "";
  parsed.hash = "";
  const pathname = parsed.pathname.replace(/\/+$/u, "");
  return `${parsed.origin}${pathname}`;
}

export interface BuildOfficeAddinManifestInput {
  readonly baseUrl: string;
  readonly displayName?: string;
  readonly allowInsecureLoopback?: boolean;
}

/**
 * Generates a single unified Office Web Add-in XML manifest targeting Excel, Word, and PowerPoint
 * so installing once covers Phase 1 (Excel) as well as Phase 2 (Word) and Phase 3 (PowerPoint).
 */
export function buildOfficeAddinManifestXml(input: BuildOfficeAddinManifestInput): string {
  const baseUrl = normalizeOfficeAddinBaseUrl(
    input.baseUrl,
    input.allowInsecureLoopback === undefined
      ? undefined
      : { allowInsecureLoopback: input.allowInsecureLoopback },
  );
  const origin = new URL(baseUrl).origin;
  const displayName = escapeXml((input.displayName ?? OFFICE_ADDIN_DISPLAY_NAME).trim());
  const escapedOrigin = escapeXml(origin);
  const excelUrl = escapeXml(`${baseUrl}/?host=excel`);
  const wordUrl = escapeXml(`${baseUrl}/?host=word`);
  const pptUrl = escapeXml(`${baseUrl}/?host=powerpoint`);
  const icon16 = escapeXml(`${baseUrl}/icons/icon-16.png`);
  const icon32 = escapeXml(`${baseUrl}/icons/icon-32.png`);
  const icon80 = escapeXml(`${baseUrl}/icons/icon-80.png`);

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<OfficeApp
  xmlns="http://schemas.microsoft.com/office/appforoffice/1.1"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xmlns:bt="http://schemas.microsoft.com/office/officeappbasictypes/1.0"
  xmlns:ov="http://schemas.microsoft.com/office/taskpaneappversionoverrides"
  xsi:type="TaskPaneApp">
  <Id>${OFFICE_ADDIN_ID}</Id>
  <Version>${OFFICE_ADDIN_VERSION}</Version>
  <ProviderName>${displayName}</ProviderName>
  <DefaultLocale>en-US</DefaultLocale>
  <DisplayName DefaultValue="${displayName}" />
  <Description DefaultValue="Co-edit live Excel, Word, and PowerPoint documents with your AnyWork agents." />
  <IconUrl DefaultValue="${icon32}" />
  <HighResolutionIconUrl DefaultValue="${icon80}" />
  <SupportUrl DefaultValue="${escapedOrigin}" />
  <AppDomains>
    <AppDomain>${escapedOrigin}</AppDomain>
  </AppDomains>
  <Hosts>
    <Host Name="Workbook" />
    <Host Name="Document" />
    <Host Name="Presentation" />
  </Hosts>
  <DefaultSettings>
    <SourceLocation DefaultValue="${excelUrl}" />
  </DefaultSettings>
  <Permissions>ReadWriteDocument</Permissions>
  <VersionOverrides xmlns="http://schemas.microsoft.com/office/taskpaneappversionoverrides" xsi:type="VersionOverridesV1_0">
    <Hosts>
      <Host xsi:type="Workbook">
        <DesktopFormFactor>
          <ExtensionPoint xsi:type="PrimaryCommandSurface">
            <OfficeTab id="TabHome">
              <Group id="AnyWork.Excel.Group">
                <Label resid="AnyWork.GroupLabel" />
                <Icon>
                  <bt:Image size="16" resid="AnyWork.Icon16" />
                  <bt:Image size="32" resid="AnyWork.Icon32" />
                  <bt:Image size="80" resid="AnyWork.Icon80" />
                </Icon>
                <Control xsi:type="Button" id="AnyWork.Excel.OpenTaskPane">
                  <Label resid="AnyWork.ButtonLabel" />
                  <Supertip>
                    <Title resid="AnyWork.ButtonLabel" />
                    <Description resid="AnyWork.ButtonTooltip" />
                  </Supertip>
                  <Icon>
                    <bt:Image size="16" resid="AnyWork.Icon16" />
                    <bt:Image size="32" resid="AnyWork.Icon32" />
                    <bt:Image size="80" resid="AnyWork.Icon80" />
                  </Icon>
                  <Action xsi:type="ShowTaskpane">
                    <TaskpaneId>AnyWork.Taskpane</TaskpaneId>
                    <SourceLocation resid="AnyWork.ExcelTaskpaneUrl" />
                  </Action>
                </Control>
              </Group>
            </OfficeTab>
          </ExtensionPoint>
        </DesktopFormFactor>
      </Host>
      <Host xsi:type="Document">
        <DesktopFormFactor>
          <ExtensionPoint xsi:type="PrimaryCommandSurface">
            <OfficeTab id="TabHome">
              <Group id="AnyWork.Word.Group">
                <Label resid="AnyWork.GroupLabel" />
                <Icon>
                  <bt:Image size="16" resid="AnyWork.Icon16" />
                  <bt:Image size="32" resid="AnyWork.Icon32" />
                  <bt:Image size="80" resid="AnyWork.Icon80" />
                </Icon>
                <Control xsi:type="Button" id="AnyWork.Word.OpenTaskPane">
                  <Label resid="AnyWork.ButtonLabel" />
                  <Supertip>
                    <Title resid="AnyWork.ButtonLabel" />
                    <Description resid="AnyWork.ButtonTooltip" />
                  </Supertip>
                  <Icon>
                    <bt:Image size="16" resid="AnyWork.Icon16" />
                    <bt:Image size="32" resid="AnyWork.Icon32" />
                    <bt:Image size="80" resid="AnyWork.Icon80" />
                  </Icon>
                  <Action xsi:type="ShowTaskpane">
                    <TaskpaneId>AnyWork.Taskpane</TaskpaneId>
                    <SourceLocation resid="AnyWork.WordTaskpaneUrl" />
                  </Action>
                </Control>
              </Group>
            </OfficeTab>
          </ExtensionPoint>
        </DesktopFormFactor>
      </Host>
      <Host xsi:type="Presentation">
        <DesktopFormFactor>
          <ExtensionPoint xsi:type="PrimaryCommandSurface">
            <OfficeTab id="TabHome">
              <Group id="AnyWork.PowerPoint.Group">
                <Label resid="AnyWork.GroupLabel" />
                <Icon>
                  <bt:Image size="16" resid="AnyWork.Icon16" />
                  <bt:Image size="32" resid="AnyWork.Icon32" />
                  <bt:Image size="80" resid="AnyWork.Icon80" />
                </Icon>
                <Control xsi:type="Button" id="AnyWork.PowerPoint.OpenTaskPane">
                  <Label resid="AnyWork.ButtonLabel" />
                  <Supertip>
                    <Title resid="AnyWork.ButtonLabel" />
                    <Description resid="AnyWork.ButtonTooltip" />
                  </Supertip>
                  <Icon>
                    <bt:Image size="16" resid="AnyWork.Icon16" />
                    <bt:Image size="32" resid="AnyWork.Icon32" />
                    <bt:Image size="80" resid="AnyWork.Icon80" />
                  </Icon>
                  <Action xsi:type="ShowTaskpane">
                    <TaskpaneId>AnyWork.Taskpane</TaskpaneId>
                    <SourceLocation resid="AnyWork.PptTaskpaneUrl" />
                  </Action>
                </Control>
              </Group>
            </OfficeTab>
          </ExtensionPoint>
        </DesktopFormFactor>
      </Host>
    </Hosts>
    <Resources>
      <bt:Images>
        <bt:Image id="AnyWork.Icon16" DefaultValue="${icon16}" />
        <bt:Image id="AnyWork.Icon32" DefaultValue="${icon32}" />
        <bt:Image id="AnyWork.Icon80" DefaultValue="${icon80}" />
      </bt:Images>
      <bt:Urls>
        <bt:Url id="AnyWork.ExcelTaskpaneUrl" DefaultValue="${excelUrl}" />
        <bt:Url id="AnyWork.WordTaskpaneUrl" DefaultValue="${wordUrl}" />
        <bt:Url id="AnyWork.PptTaskpaneUrl" DefaultValue="${pptUrl}" />
      </bt:Urls>
      <bt:ShortStrings>
        <bt:String id="AnyWork.GroupLabel" DefaultValue="${displayName}" />
        <bt:String id="AnyWork.ButtonLabel" DefaultValue="Open ${displayName}" />
      </bt:ShortStrings>
      <bt:LongStrings>
        <bt:String id="AnyWork.ButtonTooltip" DefaultValue="Open the ${displayName} assistant task pane to collaborate on this document." />
      </bt:LongStrings>
    </Resources>
  </VersionOverrides>
</OfficeApp>
`;
}
