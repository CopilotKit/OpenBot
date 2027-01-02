/*
 * Every icon the web app and the extension draw, from Hugeicons' free set (MIT, Stroke Rounded):
 * the one icon set every app uses (docs/design-system.md, "The rest of the look").
 *
 * Each export keeps the name the app gave it when it drew Tabler's icons, so a screen imports
 * `IconPlus` from here and never names an icon set. Changing a glyph, or the whole set, is a change
 * to this file alone. OpenBot Desktop is a package of its own and keeps its few icons in
 * `desktop/src/icons.tsx`, from the same set.
 *
 * The free set has one style, an outline on a 24-unit grid at a 1.5 line. Tabler's filled variants
 * are the same outline filled in where that is what they marked (a pinned pin, an open folder, a
 * recording dot, a stop square). Where the filled face drew a mark inside it (a check in a circle,
 * an exclamation in a triangle), filling would hide the mark, so those are the outline.
 */
// The glyphs only an artifact's cards draw (artifact-icons.tsx), kept apart from the app's own.
import {
  Activity01Icon,
  Add01Icon,
  AiBrain01Icon,
  AiGenerativeIcon,
  AiImageIcon,
  AiMagicIcon,
  Airplane01Icon,
  Alert02Icon,
  AlertDiamondIcon,
  Analytics01Icon,
  AppWindowIcon,
  Archive01Icon,
  Archive02Icon,
  ArchiveRestoreIcon,
  ArrowDataTransferHorizontalIcon,
  ArrowDown01Icon,
  ArrowDown02Icon,
  ArrowDownRight01Icon,
  ArrowExpandIcon,
  ArrowLeft01Icon,
  ArrowLeft02Icon,
  ArrowMoveDownRightIcon,
  ArrowRight01Icon,
  ArrowRight02Icon,
  ArrowTurnBackwardIcon,
  ArrowTurnDownIcon,
  ArrowUp01Icon,
  ArrowUp02Icon,
  ArrowUpDownIcon,
  ArrowUpRight01Icon,
  AtIcon,
  AudioWave01Icon,
  Award01Icon,
  BadgePercentIcon,
  BalanceScaleIcon,
  BalloonsIcon,
  BankIcon,
  BanknoteIcon,
  BirthdayCakeIcon,
  BookOpen01Icon,
  BotIcon,
  BrainIcon,
  Briefcase01Icon,
  BrowserIcon,
  BubbleChatIcon,
  Bug01Icon,
  Building01Icon,
  Building03Icon,
  Building06Icon,
  BulbIcon,
  Calendar03Icon,
  CalendarSyncIcon,
  Call02Icon,
  CallIcon,
  Camera01Icon,
  Cancel01Icon,
  CanvasIcon,
  Car01Icon,
  ChartDownIcon,
  ChartHistogramIcon,
  ChartLineData01Icon,
  ChartUpIcon,
  CheckListIcon,
  CheckmarkBadge01Icon,
  CheckmarkCircle02Icon,
  CheckmarkSquare02Icon,
  ChipIcon,
  CircleDashedIcon,
  CircleIcon,
  ClipboardIcon,
  Clock01Icon,
  Clock03Icon,
  ClosedCaptionIcon,
  CloudCogIcon,
  CloudIcon,
  CloudOffIcon,
  CloudServerIcon,
  CloudUploadIcon,
  CoinsDollarIcon,
  ColorsIcon,
  CompassIcon,
  ComputerArrowDownIcon,
  ComputerIcon,
  ComputerPhoneSyncIcon,
  ComputerRemoveIcon,
  ComputerTerminal01Icon,
  Copy01Icon,
  CornerDownLeftIcon,
  CpuIcon,
  CreditCardIcon,
  CrownIcon,
  Csv01Icon,
  CubeIcon,
  Cursor01Icon,
  DashboardSpeed01Icon,
  DashboardSquare01Icon,
  DashboardSquare02Icon,
  DashboardSquareAddIcon,
  DashboardSquareRemoveIcon,
  Database01Icon,
  DatabaseLockedIcon,
  Delete02Icon,
  DeliveryTruck01Icon,
  Doc01Icon,
  DocumentValidationIcon,
  Download01Icon,
  Eraser01Icon,
  FavouriteIcon,
  File01Icon,
  File02Icon,
  FileAddIcon,
  FileAttachmentIcon,
  FileBracesIcon,
  FileRemoveIcon,
  FileScriptIcon,
  FileSpreadsheetIcon,
  Files01Icon,
  FileValidationIcon,
  FilterIcon,
  FilterRemoveIcon,
  FingerPrintIcon,
  Flag01Icon,
  FlashIcon,
  FloppyDiskIcon,
  Folder01Icon,
  FolderAddIcon,
  FolderLibraryIcon,
  FolderOpenIcon,
  FolderSearchIcon,
  GameController01Icon,
  GiftIcon,
  GitBranchIcon,
  GitCommitIcon,
  GitCompareIcon,
  GithubIcon,
  GitPullRequestIcon,
  Globe02Icon,
  GlobeOffIcon,
  GoogleDriveIcon,
  GoogleIcon,
  GridViewIcon,
  GripVerticalIcon,
  HandIcon,
  HandshakeIcon,
  HelpCircleIcon,
  HierarchyIcon,
  HierarchySquare02Icon,
  HistoryIcon,
  Home01Icon,
  HtmlFile01Icon,
  IdIcon,
  Image01Icon,
  ImageOffIcon,
  InboxIcon,
  InformationCircleIcon,
  Key01Icon,
  KeyboardIcon,
  LaptopIcon,
  Layers01Icon,
  LayoutGridIcon,
  Leaf01Icon,
  LeftToRightListBulletIcon,
  LeftToRightListNumberIcon,
  LifebuoyIcon,
  Link01Icon,
  LinkSquare02Icon,
  ListViewIcon,
  Loading03Icon,
  Location01Icon,
  LockPasswordIcon,
  Login01Icon,
  Logout01Icon,
  Mail01Icon,
  MailAdd01Icon,
  MailRemove01Icon,
  MailSend01Icon,
  MapsIcon,
  Maximize01Icon,
  Megaphone01Icon,
  Menu01Icon,
  Menu02Icon,
  Message01Icon,
  Message02Icon,
  MessageAdd01Icon,
  MessageBlockedIcon,
  MessageNotification01Icon,
  MessageQuestionIcon,
  Mic01Icon,
  MicOff01Icon,
  MicrosoftTeamsIcon,
  Minimize01Icon,
  MinusSignCircleIcon,
  MinusSignIcon,
  Moon02Icon,
  More02Icon,
  MoreHorizontalIcon,
  Mortarboard02Icon,
  MusicNote01Icon,
  NetworkIcon,
  Note01Icon,
  Notification01Icon,
  Notification03Icon,
  Notion01Icon,
  PackageIcon,
  PaintBoardIcon,
  PartyIcon,
  PauseCircleIcon,
  PauseIcon,
  Pdf01Icon,
  PencilEdit02Icon,
  PieChartIcon,
  PiggyBankIcon,
  Pin02Icon,
  PinIcon,
  PinOffIcon,
  Pizza01Icon,
  PlayCircle02Icon,
  PlayIcon,
  Plug01Icon,
  PlugSocketIcon,
  PlusSignCircleIcon,
  PlusSignIcon,
  Ppt01Icon,
  PresentationBarChart01Icon,
  ProfileIcon,
  Progress01Icon,
  Pulse01Icon,
  PuzzleIcon,
  QuoteDownIcon,
  Radar01Icon,
  ReceiptDollarIcon,
  RecordIcon,
  RefreshIcon,
  ReloadIcon,
  RepeatIcon,
  ReplaceIcon,
  Restaurant01Icon,
  Robot01Icon,
  Rocket01Icon,
  Route01Icon,
  Sad01Icon,
  Search01Icon,
  SearchList01Icon,
  SearchList02Icon,
  SecurityBlockIcon,
  SecurityCheckIcon,
  SecurityLockIcon,
  SecurityWarningIcon,
  SentIcon,
  ServerStack01Icon,
  Settings01Icon,
  Settings02Icon,
  ShapesIcon,
  Share08Icon,
  Shield01Icon,
  ShieldCheckIcon,
  ShieldKeyIcon,
  ShoppingCart01Icon,
  SidebarLeftIcon,
  SidebarRight01Icon,
  SlackIcon,
  SlidersHorizontalIcon,
  SmartPhone01Icon,
  SmileIcon,
  Sorting05Icon,
  SourceCodeIcon,
  SparklesIcon,
  SquareLock01Icon,
  SquareLock02Icon,
  SquareUnlock02Icon,
  StarIcon,
  StickyNote01Icon,
  StopCircleIcon,
  StopIcon,
  Store01Icon,
  Sun03Icon,
  SunMoonIcon,
  TableIcon,
  Tag01Icon,
  Target01Icon,
  Target02Icon,
  TeacherIcon,
  TextIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
  Tick02Icon,
  TickDouble02Icon,
  Timer01Icon,
  TimeScheduleIcon,
  ToggleOnIcon,
  TrophyIcon,
  UnavailableIcon,
  UnfoldMoreIcon,
  UnplugIcon,
  UserAccountIcon,
  UserAdd01Icon,
  UserCheck01Icon,
  UserCircle02Icon,
  UserCircleIcon,
  UserGroupIcon,
  UserIcon,
  UserMinus01Icon,
  UserMultipleIcon,
  UserQuestion01Icon,
  UserSettings01Icon,
  UserShield01Icon,
  UserSwitchIcon,
  Video01Icon,
  ViewIcon,
  ViewOffSlashIcon,
  Wallet01Icon,
  WebhookIcon,
  WindowsNewIcon,
  Wrench01Icon,
  Xls01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import {
  type ForwardRefExoticComponent,
  type ForwardRefRenderFunction,
  forwardRef,
  type RefAttributes,
  type SVGProps,
  useId,
} from "react";

import { cn } from "@/lib/utils";

export type { IconSvgElement };

export type IconProps = Omit<
  SVGProps<SVGSVGElement>,
  "ref" | "stroke" | "strokeWidth"
> & {
  /** Width and height, 24 by default. A `size-*` class wins over it. */
  size?: number | string;
  /** The line's width on the icon's 24-unit grid, under Tabler's name for it. The set's 1.5 by default. */
  stroke?: number | string;
};

export type Icon = ForwardRefExoticComponent<
  IconProps & RefAttributes<SVGSVGElement>
>;

/**
 * The set's line, for a glyph of OpenBot's own: spread into each of its elements, which is where
 * the set's glyphs carry theirs, so it draws at the same weight beside them.
 */
export const GLYPH_STROKE = {
  stroke: "currentColor",
  strokeLinecap: "round",
  strokeLinejoin: "round",
  strokeWidth: "1.5",
} as const;

/**
 * An icon from a Hugeicons glyph, or from a glyph of OpenBot's own drawn on the same grid.
 *
 * `name` becomes the `icon-<name>` class, which says which glyph a test is looking at without
 * naming the set it comes from.
 */
export function defineIcon(
  name: string,
  glyph: IconSvgElement,
  { filled = false }: { filled?: boolean } = {},
): Icon {
  // biome-ignore lint/correctness/noComponentHookFactories: called once per icon at module load, like lucide's createLucideIcon; never during a render.
  const Component = forwardRef<SVGSVGElement, IconProps>(
    ({ className, stroke, ...props }, ref) => (
      <HugeiconsIcon
        ref={ref}
        icon={glyph}
        className={cn("icon", `icon-${name}`, className)}
        // Left out rather than undefined: an undefined `fill` would replace the set's `none`.
        {...(filled ? { fill: "currentColor" } : {})}
        {...(stroke === undefined ? {} : { strokeWidth: Number(stroke) })}
        {...props}
      />
    ),
  );
  Component.displayName = `Icon(${name})`;
  return Component;
}

/**
 * An icon of OpenBot's own that a glyph can't say (a mask with an id of its own), named as
 * `defineIcon` names its icons. Like `defineIcon`, a call makes a component and nothing else: the
 * artifacts kit marks both calls pure, so a page that doesn't draw the icon carries none of it
 * (app/scripts/build-artifacts-kit.ts). A component made and named at the top of this file instead
 * would be kept in every page that draws any icon.
 */
function drawIcon(
  name: string,
  render: ForwardRefRenderFunction<SVGSVGElement, IconProps>,
): Icon {
  // biome-ignore lint/correctness/noComponentHookFactories: called once per icon at module load, as defineIcon is; never during a render.
  const Component = forwardRef<SVGSVGElement, IconProps>(render);
  Component.displayName = `Icon(${name})`;
  return Component;
}

export const IconAdjustments = defineIcon("adjustments", SlidersHorizontalIcon);
export const IconAdjustmentsHorizontal = defineIcon(
  "adjustments-horizontal",
  SlidersHorizontalIcon,
);
export const IconAiGenerative = defineIcon("ai-generative", AiGenerativeIcon);
export const IconAiMagic = defineIcon("ai-magic", AiMagicIcon);
export const IconAt = defineIcon("at", AtIcon);
export const IconAlertOctagon = defineIcon("alert-octagon", AlertDiamondIcon);
export const IconAlertTriangle = defineIcon("alert-triangle", Alert02Icon);
export const IconAlertTriangleFilled = defineIcon(
  "alert-triangle-filled",
  Alert02Icon,
);
export const IconAppWindow = defineIcon("app-window", AppWindowIcon);
export const IconApps = defineIcon("apps", DashboardSquare01Icon);
export const IconAppsOff = defineIcon("apps-off", DashboardSquareRemoveIcon);
export const IconArchive = defineIcon("archive", Archive02Icon);
export const IconArrowDown = defineIcon("arrow-down", ArrowDown02Icon);
export const IconArrowDownRight = defineIcon(
  "arrow-down-right",
  ArrowDownRight01Icon,
);
export const IconArrowLeft = defineIcon("arrow-left", ArrowLeft02Icon);
export const IconArrowRight = defineIcon("arrow-right", ArrowRight02Icon);
export const IconArrowsExchange = defineIcon(
  "arrows-exchange",
  ArrowDataTransferHorizontalIcon,
);
export const IconArrowsMaximize = defineIcon(
  "arrows-maximize",
  ArrowExpandIcon,
);
export const IconArrowsSort = defineIcon("arrows-sort", Sorting05Icon);
export const IconArrowsVertical = defineIcon(
  "arrows-vertical",
  ArrowUpDownIcon,
);
export const IconArrowUp = defineIcon("arrow-up", ArrowUp02Icon);
export const IconArrowUpRight = defineIcon(
  "arrow-up-right",
  ArrowUpRight01Icon,
);
export const IconBan = defineIcon("ban", UnavailableIcon);
export const IconBell = defineIcon("bell", Notification01Icon);
export const IconBellRinging = defineIcon("bell-ringing", Notification03Icon);
export const IconBolt = defineIcon("bolt", FlashIcon);
export const IconBook = defineIcon("book", BookOpen01Icon);
export const IconBox = defineIcon("box", PackageIcon);
export const IconBrain = defineIcon("brain", AiBrain01Icon);
export const IconBrandGithub = defineIcon("brand-github", GithubIcon);
export const IconBrandGoogle = defineIcon("brand-google", GoogleIcon);
export const IconBrandGoogleDrive = defineIcon(
  "brand-google-drive",
  GoogleDriveIcon,
);
export const IconBrandNotion = defineIcon("brand-notion", Notion01Icon);
export const IconBrandSlack = defineIcon("brand-slack", SlackIcon);
export const IconBrandTeams = defineIcon("brand-teams", MicrosoftTeamsIcon);
export const IconBrandWindows = defineIcon("brand-windows", WindowsNewIcon);
export const IconBrowser = defineIcon("browser", BrowserIcon);
export const IconBug = defineIcon("bug", Bug01Icon);
export const IconBuilding = defineIcon("building", Building03Icon);
export const IconBuildingBank = defineIcon("building-bank", BankIcon);
export const IconBuildingSkyscraper = defineIcon(
  "building-skyscraper",
  Building06Icon,
);
export const IconBulb = defineIcon("bulb", BulbIcon);
export const IconCalendarRepeat = defineIcon(
  "calendar-repeat",
  CalendarSyncIcon,
);
export const IconCalendarTime = defineIcon("calendar-time", Calendar03Icon);
export const IconCamera = defineIcon("camera", Camera01Icon);
export const IconChalkboardTeacher = defineIcon(
  "chalkboard-teacher",
  TeacherIcon,
);
export const IconChartBar = defineIcon("chart-bar", ChartHistogramIcon);
export const IconCheck = defineIcon("check", Tick02Icon);
export const IconChecklist = defineIcon("checklist", CheckListIcon);
export const IconChecks = defineIcon("checks", TickDouble02Icon);
export const IconChevronDown = defineIcon("chevron-down", ArrowDown01Icon);
export const IconChevronLeft = defineIcon("chevron-left", ArrowLeft01Icon);
export const IconChevronRight = defineIcon("chevron-right", ArrowRight01Icon);
export const IconChevronUp = defineIcon("chevron-up", ArrowUp01Icon);
export const IconCircleCheck = defineIcon(
  "circle-check",
  CheckmarkCircle02Icon,
);
export const IconCircleCheckFilled = defineIcon(
  "circle-check-filled",
  CheckmarkCircle02Icon,
);
export const IconCircle = defineIcon("circle", CircleIcon);
export const IconCircleDashed = defineIcon("circle-dashed", CircleDashedIcon);
export const IconCircleMinus = defineIcon("circle-minus", MinusSignCircleIcon);
export const IconCirclePlus = defineIcon("circle-plus", PlusSignCircleIcon);
export const IconClipboard = defineIcon("clipboard", ClipboardIcon);
export const IconClock = defineIcon("clock", Clock01Icon);
export const IconClockHour3 = defineIcon("clock-hour-3", Clock03Icon);
export const IconClockPlay = defineIcon("clock-play", TimeScheduleIcon);
export const IconCloud = defineIcon("cloud", CloudIcon);
export const IconCloudCog = defineIcon("cloud-cog", CloudCogIcon);
export const IconCloudComputing = defineIcon(
  "cloud-computing",
  CloudServerIcon,
);
export const IconCloudOff = defineIcon("cloud-off", CloudOffIcon);
export const IconCloudUpload = defineIcon("cloud-upload", CloudUploadIcon);
export const IconCode = defineIcon("code", SourceCodeIcon);
export const IconCompass = defineIcon("compass", CompassIcon);
export const IconCopy = defineIcon("copy", Copy01Icon);
export const IconCornerDownLeft = defineIcon(
  "corner-down-left",
  CornerDownLeftIcon,
);
export const IconCornerDownRight = defineIcon(
  "corner-down-right",
  ArrowMoveDownRightIcon,
);
export const IconCpu = defineIcon("cpu", CpuIcon);
export const IconCreditCard = defineIcon("credit-card", CreditCardIcon);
export const IconCube = defineIcon("cube", CubeIcon);
export const IconDatabase = defineIcon("database", Database01Icon);
export const IconDatabaseOff = defineIcon("database-off", DatabaseLockedIcon);
export const IconDeviceDesktop = defineIcon("device-desktop", ComputerIcon);
export const IconDeviceDesktopDown = defineIcon(
  "device-desktop-down",
  ComputerArrowDownIcon,
);
/* The free set has no computer with a warning on it; an unreachable computer takes Off's glyph. */
export const IconDeviceDesktopExclamation = defineIcon(
  "device-desktop-exclamation",
  ComputerRemoveIcon,
);
export const IconDeviceDesktopOff = defineIcon(
  "device-desktop-off",
  ComputerRemoveIcon,
);
export const IconDeviceFloppy = defineIcon("device-floppy", FloppyDiskIcon);
export const IconDeviceLaptop = defineIcon("device-laptop", LaptopIcon);
export const IconDeviceMobile = defineIcon("device-mobile", SmartPhone01Icon);
export const IconDeviceMobileMessage = defineIcon(
  "device-mobile-message",
  MessageNotification01Icon,
);
export const IconDevices = defineIcon("devices", ComputerPhoneSyncIcon);
export const IconDocumentValidation = defineIcon(
  "document-validation",
  DocumentValidationIcon,
);
export const IconDots = defineIcon("dots", MoreHorizontalIcon);
export const IconDownload = defineIcon("download", Download01Icon);
export const IconEraser = defineIcon("eraser", Eraser01Icon);
export const IconExternalLink = defineIcon("external-link", LinkSquare02Icon);
export const IconEye = defineIcon("eye", ViewIcon);
export const IconEyeCheck = defineIcon("eye-check", CheckmarkBadge01Icon);
export const IconEyeOff = defineIcon("eye-off", ViewOffSlashIcon);
export const IconFile = defineIcon("file", File01Icon);
export const IconFileAttachment = defineIcon(
  "file-attachment",
  FileAttachmentIcon,
);
export const IconFileCheck = defineIcon("file-check", FileValidationIcon);
export const IconFileOff = defineIcon("file-off", FileRemoveIcon);
export const IconFilePlus = defineIcon("file-plus", FileAddIcon);
export const IconFiles = defineIcon("files", Files01Icon);
export const IconFileSpreadsheet = defineIcon(
  "file-spreadsheet",
  FileSpreadsheetIcon,
);
export const IconFileText = defineIcon("file-text", File02Icon);
export const IconFileTypeCsv = defineIcon("file-type-csv", Csv01Icon);
export const IconFileTypeDocx = defineIcon("file-type-docx", Doc01Icon);
export const IconFileTypeHtml = defineIcon("file-type-html", HtmlFile01Icon);
export const IconFileTypePdf = defineIcon("file-type-pdf", Pdf01Icon);
export const IconFileTypePpt = defineIcon("file-type-ppt", Ppt01Icon);
export const IconFileTypeXls = defineIcon("file-type-xls", Xls01Icon);
export const IconFilter = defineIcon("filter", FilterIcon);
export const IconFilterOff = defineIcon("filter-off", FilterRemoveIcon);
export const IconFingerprint = defineIcon("fingerprint", FingerPrintIcon);
export const IconFlag = defineIcon("flag", Flag01Icon);
export const IconFolder = defineIcon("folder", Folder01Icon);
export const IconFolderFilled = defineIcon("folder-filled", Folder01Icon, {
  filled: true,
});
export const IconFolders = defineIcon("folders", FolderLibraryIcon);
export const IconFolderSearch = defineIcon("folder-search", FolderSearchIcon);
export const IconGauge = defineIcon("gauge", DashboardSpeed01Icon);
export const IconGitBranch = defineIcon("git-branch", GitBranchIcon);
export const IconGitCommit = defineIcon("git-commit", GitCommitIcon);
export const IconGitCompare = defineIcon("git-compare", GitCompareIcon);
export const IconGitPullRequest = defineIcon(
  "git-pull-request",
  GitPullRequestIcon,
);
export const IconHandStop = defineIcon("hand-stop", HandIcon);
export const IconHeartbeat = defineIcon("heartbeat", Pulse01Icon);
export const IconHelpCircle = defineIcon("help-circle", HelpCircleIcon);
export const IconHierarchy2 = defineIcon("hierarchy-2", HierarchyIcon);
export const IconHistory = defineIcon("history", HistoryIcon);
export const IconHome = defineIcon("home", Home01Icon);
export const IconId = defineIcon("id", IdIcon);
export const IconInbox = defineIcon("inbox", InboxIcon);
export const IconInfoCircle = defineIcon("info-circle", InformationCircleIcon);
export const IconJson = defineIcon("json", FileBracesIcon);
export const IconKey = defineIcon("key", Key01Icon);
export const IconKeyboard = defineIcon("keyboard", KeyboardIcon);
export const IconLayoutCollage = defineIcon("layout-collage", LayoutGridIcon);
export const IconLayoutDashboard = defineIcon(
  "layout-dashboard",
  DashboardSquare02Icon,
);
export const IconLayoutGrid = defineIcon("layout-grid", GridViewIcon);
export const IconLayoutList = defineIcon("layout-list", ListViewIcon);
export const IconLayoutSidebar = defineIcon("layout-sidebar", SidebarLeftIcon);
/** Show or hide the work panels, in a Bot's chat head (the design's SidebarRight01). */
export const IconLayoutSidebarRight = defineIcon(
  "layout-sidebar-right",
  SidebarRight01Icon,
);
export const IconLifebuoy = defineIcon("lifebuoy", LifebuoyIcon);
export const IconLink = defineIcon("link", Link01Icon);
export const IconList = defineIcon("list", Menu01Icon);
export const IconListCheck = defineIcon("list-check", CheckListIcon);
export const IconListDetails = defineIcon(
  "list-details",
  LeftToRightListBulletIcon,
);
export const IconListSquare = defineIcon("list-square", ProfileIcon);
export const IconListNumbers = defineIcon(
  "list-numbers",
  LeftToRightListNumberIcon,
);
export const IconListSearch = defineIcon("list-search", SearchList01Icon);
export const IconLoader = defineIcon("loader", Loading03Icon);
export const IconLoader2 = defineIcon("loader-2", Loading03Icon);
export const IconLock = defineIcon("lock", SquareLock02Icon);
export const IconLockAccess = defineIcon("lock-access", LockPasswordIcon);
export const IconLockOff = defineIcon("lock-off", SquareUnlock02Icon);
export const IconLockOpen = defineIcon("lock-open", SquareUnlock02Icon);
export const IconLogin2 = defineIcon("login-2", Login01Icon);
export const IconLogout = defineIcon("logout", Logout01Icon);
export const IconMail = defineIcon("mail", Mail01Icon);
export const IconMailOff = defineIcon("mail-off", MailRemove01Icon);
export const IconMailPlus = defineIcon("mail-plus", MailAdd01Icon);
export const IconMailShare = defineIcon("mail-share", MailSend01Icon);
export const IconMarkdown = defineIcon("markdown", FileScriptIcon);
export const IconMaximize = defineIcon("maximize", Maximize01Icon);
export const IconMenu2 = defineIcon("menu-2", Menu02Icon);
export const IconMessage = defineIcon("message", Message01Icon);
export const IconMessageChatbot = defineIcon("message-chatbot", BotIcon);
export const IconMessageCircle = defineIcon("message-circle", BubbleChatIcon);
export const IconMessageOff = defineIcon("message-off", MessageBlockedIcon);
export const IconMessagePlus = defineIcon("message-plus", MessageAdd01Icon);
export const IconMessageQuestion = defineIcon(
  "message-question",
  MessageQuestionIcon,
);
export const IconMessages = defineIcon("messages", Message02Icon);
export const IconMicrophone = defineIcon("microphone", Mic01Icon);
export const IconMicrophoneOff = defineIcon("microphone-off", MicOff01Icon);
export const IconMinimize = defineIcon("minimize", Minimize01Icon);
export const IconMoodSad = defineIcon("mood-sad", Sad01Icon);
export const IconNetwork = defineIcon("network", NetworkIcon);
export const IconNotes = defineIcon("notes", Note01Icon);
export const IconPalette = defineIcon("palette", PaintBoardIcon);
export const IconPencil = defineIcon("pencil", PencilEdit02Icon);
export const IconPhoto = defineIcon("photo", Image01Icon);
export const IconPhotoAi = defineIcon("photo-ai", AiImageIcon);
export const IconPhotoOff = defineIcon("photo-off", ImageOffIcon);
export const IconPin = defineIcon("pin", PinIcon);
/** The phone's swipe-to-pin mark: the design draws Pin02, not Pin. */
export const IconPin02 = defineIcon("pin-02", Pin02Icon);
export const IconPinFilled = defineIcon("pin-filled", PinIcon, {
  filled: true,
});
export const IconPinnedOff = defineIcon("pinned-off", PinOffIcon);
export const IconPlayerPause = defineIcon("player-pause", PauseIcon);
/*
 * A stopped thing's status, in the tile a task's card, row and link draw their state in. The plain
 * stop square read there as an empty checkbox (found in the product, 2026-12-09), so a status says
 * stop in a circle: the person's own stop, and OpenBot's, which is paused until a reply carries it
 * on. The square stays on the Stop buttons, beside their word.
 */
export const IconPlayerStopCircle = defineIcon(
  "player-stop-circle",
  StopCircleIcon,
);
export const IconPlayerPauseCircle = defineIcon(
  "player-pause-circle",
  PauseCircleIcon,
);
export const IconPlayerPlay = defineIcon("player-play", PlayIcon);
/** Run now, on a routine's row in the work panels (the design's PlayCircle02). */
export const IconPlayerPlayCircle = defineIcon(
  "player-play-circle",
  PlayCircle02Icon,
);
export const IconPlayerRecord = defineIcon("player-record", RecordIcon);
export const IconPlayerRecordFilled = defineIcon(
  "player-record-filled",
  RecordIcon,
  { filled: true },
);
export const IconPlayerStop = defineIcon("player-stop", StopIcon);
export const IconPlayerStopFilled = defineIcon("player-stop-filled", StopIcon, {
  filled: true,
});
export const IconPlug = defineIcon("plug", Plug01Icon);
export const IconPlugConnected = defineIcon("plug-connected", PlugSocketIcon);
export const IconPlugConnectedX = defineIcon("plug-connected-x", UnplugIcon);
export const IconPlugOff = defineIcon("plug-off", UnplugIcon);
export const IconPlus = defineIcon("plus", PlusSignIcon);
export const IconPointer = defineIcon("pointer", Cursor01Icon);
export const IconPresentation = defineIcon(
  "presentation",
  PresentationBarChart01Icon,
);
export const IconProgress = defineIcon("progress", Progress01Icon);
export const IconPlugins = defineIcon("plugins", DashboardSquareAddIcon);
export const IconPuzzle = defineIcon("puzzle", PuzzleIcon);
export const IconQuote = defineIcon("quote", QuoteDownIcon);
export const IconRadar = defineIcon("radar", Radar01Icon);
export const IconRefresh = defineIcon("refresh", RefreshIcon);
export const IconReload = defineIcon("reload", ReloadIcon);
export const IconRepeat = defineIcon("repeat", RepeatIcon);
export const IconReplace = defineIcon("replace", ReplaceIcon);
export const IconRobot = defineIcon("robot", Robot01Icon);
export const IconRoute = defineIcon("route", Route01Icon);
export const IconSchool = defineIcon("school", Mortarboard02Icon);
export const IconSearch = defineIcon("search", Search01Icon);
export const IconSelector = defineIcon("selector", UnfoldMoreIcon);
export const IconSend = defineIcon("send", SentIcon);
export const IconServer = defineIcon("server", ServerStack01Icon);
export const IconSettings = defineIcon("settings", Settings01Icon);
export const IconShare = defineIcon("share", Share08Icon);
export const IconShieldCheck = defineIcon("shield-check", SecurityCheckIcon);
export const IconShieldExclamation = defineIcon(
  "shield-exclamation",
  SecurityWarningIcon,
);
export const IconShieldLock = defineIcon("shield-lock", SecurityLockIcon);
export const IconShieldX = defineIcon("shield-x", SecurityBlockIcon);
export const IconSitemap = defineIcon("sitemap", HierarchyIcon);
export const IconSparkles = defineIcon("sparkles", SparklesIcon);
export const IconSpeakerphone = defineIcon("speakerphone", Megaphone01Icon);
export const IconSquareCheck = defineIcon(
  "square-check",
  CheckmarkSquare02Icon,
);
export const IconStack2 = defineIcon("stack-2", Layers01Icon);
export const IconStar = defineIcon("star", StarIcon);
export const IconSubtask = defineIcon("subtask", HierarchySquare02Icon);
/** The morning brief: its card in the Chief of Staff's conversation and its settings row. */
export const IconSun = defineIcon("sun", Sun03Icon);
export const IconSunMoon = defineIcon("sun-moon", SunMoonIcon);
export const IconTable = defineIcon("table", TableIcon);
export const IconTag = defineIcon("tag", Tag01Icon);
export const IconTarget = defineIcon("target", Target01Icon);
export const IconTargetArrow = defineIcon("target-arrow", Target02Icon);
export const IconTerminal2 = defineIcon("terminal-2", ComputerTerminal01Icon);
export const IconTextCaption = defineIcon("text-caption", TextIcon);
export const IconThumbDown = defineIcon("thumb-down", ThumbsDownIcon);
export const IconThumbUp = defineIcon("thumb-up", ThumbsUpIcon);
/** A thumb up the person pressed, filled in as ChatGPT's is once rated. */
export const IconThumbUpFilled = defineIcon("thumb-up-filled", ThumbsUpIcon, {
  filled: true,
});
export const IconToggleRight = defineIcon("toggle-right", ToggleOnIcon);
export const IconTool = defineIcon("tool", Wrench01Icon);
export const IconTrash = defineIcon("trash", Delete02Icon);
export const IconTriangleSquareCircle = defineIcon(
  "triangle-square-circle",
  ShapesIcon,
);
export const IconUser = defineIcon("user", UserIcon);
export const IconUserCheck = defineIcon("user-check", UserCheck01Icon);
export const IconUserCircle = defineIcon("user-circle", UserCircleIcon);
/** The phone tab bar's Account (redesign-phone/tab-bar.tsx). */
export const IconUserCircle02 = defineIcon("user-circle-02", UserCircle02Icon);
export const IconUserCog = defineIcon("user-cog", UserSettings01Icon);
export const IconUserMinus = defineIcon("user-minus", UserMinus01Icon);
export const IconUserPlus = defineIcon("user-plus", UserAdd01Icon);
export const IconUserQuestion = defineIcon("user-question", UserQuestion01Icon);
export const IconUsers = defineIcon("users", UserGroupIcon);
export const IconUsersGroup = defineIcon("users-group", UserMultipleIcon);
export const IconUserShield = defineIcon("user-shield", UserShield01Icon);
export const IconVideo = defineIcon("video", Video01Icon);
export const IconWaveSine = defineIcon("wave-sine", AudioWave01Icon);
export const IconWebhook = defineIcon("webhook", WebhookIcon);
/** Home's Workspace button: the design's nine-dot grid (its More02). */
export const IconWorkspace = defineIcon("more-02", More02Icon);
export const IconWorld = defineIcon("world", Globe02Icon);
export const IconWorldOff = defineIcon("world-off", GlobeOffIcon);
export const IconX = defineIcon("x", Cancel01Icon);
export const IconZoomQuestion = defineIcon("zoom-question", SearchList02Icon);

// The new design's Bot settings, and its Settings rows, draw these glyphs by the design's own names.
export const IconActivity = defineIcon("activity", Activity01Icon);
export const IconCanvas = defineIcon("canvas", CanvasIcon);
export const IconMemory = defineIcon("memory", BrainIcon);
export const IconMinus = defineIcon("minus", MinusSignIcon);
export const IconShieldTick = defineIcon("shield-tick", ShieldCheckIcon);
export const IconUserAccount = defineIcon("user-account", UserAccountIcon);

/* The icons only an artifact's cards draw (artifacts/kinds/artifact-icons.tsx). */
export const IconAnalytics = defineIcon("analytics", Analytics01Icon);
export const IconAward = defineIcon("award", Award01Icon);
export const IconBalloon = defineIcon("balloon", BalloonsIcon);
export const IconBanknote = defineIcon("banknote", BanknoteIcon);
export const IconBriefcase = defineIcon("briefcase", Briefcase01Icon);
export const IconBuildingStore = defineIcon("building-store", Store01Icon);
export const IconCake = defineIcon("cake", BirthdayCakeIcon);
export const IconCar = defineIcon("car", Car01Icon);
export const IconChartLine = defineIcon("chart-line", ChartLineData01Icon);
export const IconChartPie = defineIcon("chart-pie", PieChartIcon);
export const IconCoins = defineIcon("coins", CoinsDollarIcon);
export const IconConfetti = defineIcon("confetti", PartyIcon);
export const IconCrown = defineIcon("crown", CrownIcon);
export const IconDeviceGamepad = defineIcon(
  "device-gamepad",
  GameController01Icon,
);
export const IconGift = defineIcon("gift", GiftIcon);
export const IconHandshake = defineIcon("handshake", HandshakeIcon);
export const IconHeart = defineIcon("heart", FavouriteIcon);
export const IconLeaf = defineIcon("leaf", Leaf01Icon);
export const IconMap = defineIcon("map", MapsIcon);
export const IconMapPin = defineIcon("map-pin", Location01Icon);
export const IconMoodSmile = defineIcon("mood-smile", SmileIcon);
export const IconMusic = defineIcon("music", MusicNote01Icon);
export const IconPercentage = defineIcon("percentage", BadgePercentIcon);
export const IconPhone = defineIcon("phone", CallIcon);
export const IconPigMoney = defineIcon("pig-money", PiggyBankIcon);
export const IconPizza = defineIcon("pizza", Pizza01Icon);
export const IconPlane = defineIcon("plane", Airplane01Icon);
export const IconReceipt = defineIcon("receipt", ReceiptDollarIcon);
export const IconRocket = defineIcon("rocket", Rocket01Icon);
export const IconScale = defineIcon("scale", BalanceScaleIcon);
export const IconShoppingCart = defineIcon("shopping-cart", ShoppingCart01Icon);
export const IconStopwatch = defineIcon("stopwatch", Timer01Icon);
export const IconToolsKitchen = defineIcon("tools-kitchen", Restaurant01Icon);
export const IconTrendingDown = defineIcon("trending-down", ChartDownIcon);
export const IconTrendingUp = defineIcon("trending-up", ChartUpIcon);
export const IconTrophy = defineIcon("trophy", TrophyIcon);
export const IconTruck = defineIcon("truck", DeliveryTruck01Icon);
export const IconWallet = defineIcon("wallet", Wallet01Icon);

// The new design's Settings and Admin settings rows (with Activity, Canvas and User account above).
export const IconMagic = defineIcon("magic", AiMagicIcon);
export const IconOrganization = defineIcon("organization", Building01Icon);
export const IconChip = defineIcon("chip", ChipIcon);
export const IconColors = defineIcon("colors", ColorsIcon);
export const IconMoon = defineIcon("moon", Moon02Icon);
export const IconShield = defineIcon("shield", Shield01Icon);
export const IconShieldKey = defineIcon("shield-key", ShieldKeyIcon);
/*
 * The glyphs the new design's Settings rows draw where today's set has none of the same shape:
 * AI providers, Memory and Vault on Every Bot and Account access.
 */
export const IconModels = defineIcon("models", BrainIcon);
export const IconSquareLock = defineIcon("square-lock", SquareLock01Icon);
export const IconStickyNote = defineIcon("sticky-note", StickyNote01Icon);

/** The glyphs the new design's list draws, from the app's icon set, by the design's own names. */
/**
 * The design's approval mark (its iApprovalMark): a solid shield with a tick cut out of it, so the
 * row's face shows through the tick. Its own drawing rather than the set's, as the design draws it;
 * solid, so it has no line.
 */
const ApprovalMark = drawIcon(
  "approval-mark",
  function ApprovalMarkGlyph(
    { className, size = 24, stroke: _stroke, ...props },
    ref,
  ) {
    const cut = `approval-cut-${useId().replace(/[^\w-]/g, "")}`;
    return (
      <svg
        aria-hidden="true"
        className={cn("icon", "icon-approval-mark", className)}
        fill="none"
        height={size}
        ref={ref}
        viewBox="0 0 24 24"
        width={size}
        xmlns="http://www.w3.org/2000/svg"
        {...props}
      >
        <mask
          height="24"
          id={cut}
          maskUnits="userSpaceOnUse"
          width="24"
          x="0"
          y="0"
        >
          <rect fill="white" height="24" width="24" />
          <path
            d="M5 14L8.5 17.5L19 6.5"
            fill="none"
            stroke="black"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="4.1"
            transform="translate(4.2 3.75) scale(.65)"
          />
        </mask>
        <path
          d="M20.9922 11.1833V8.28029C20.9922 6.64029 20.9922 5.82028 20.5881 5.28529C20.184 4.75029 19.2703 4.49056 17.4429 3.9711C16.1944 3.6162 15.0938 3.18863 14.2145 2.79829C13.0156 2.2661 12.4161 2 11.9922 2C11.5682 2 10.9688 2.2661 9.7699 2.79829C8.89057 3.18863 7.79002 3.61619 6.54152 3.9711C4.71411 4.49056 3.80041 4.75029 3.3963 5.28529C2.99219 5.82028 2.99219 6.64029 2.99219 8.28029V11.1833C2.99219 16.8085 8.05496 20.1835 10.5861 21.5194C11.1932 21.8398 11.4968 22 11.9922 22C12.4876 22 12.7911 21.8398 13.3982 21.5194C15.9294 20.1835 20.9922 16.8085 20.9922 11.1833Z"
          fill="currentColor"
          mask={`url(#${cut})`}
        />
      </svg>
    );
  },
);

/*
 * The list's glyphs that the groups below share, each made once and named, so a group takes it by
 * its name and not by reading `ListIcon`. Everything at the top of this file is an icon call, a
 * glyph or a group of those, with no spread and no property read: that is what lets a Bot's page,
 * built from the artifacts kit, leave out every icon it doesn't draw (app/scripts/build-artifacts-kit.ts).
 * For the same reason a glyph here writes the set's line out rather than spreading GLYPH_STROKE.
 */
const ListAdd = defineIcon("add-01", Add01Icon);
const ListArchive = defineIcon("archive-01", Archive01Icon);
const ListUnarchive = defineIcon("archive-restore", ArchiveRestoreIcon);
const ListChoose = defineIcon("arrow-down-01", ArrowDown01Icon);
const ListDisclose = defineIcon("arrow-right-01", ArrowRight01Icon);
const ListOpen = defineIcon("arrow-up-right-01", ArrowUpRight01Icon);
const ListRemove = defineIcon("delete-02", Delete02Icon);
const ListChat = defineIcon("message-01", Message01Icon);
const ListMore = defineIcon("more-horizontal", MoreHorizontalIcon);
const ListDraft = defineIcon("pencil-edit-02", PencilEdit02Icon);
const ListPin = defineIcon("pin-02", Pin02Icon);
const ListDetails = defineIcon("sliders-horizontal", SlidersHorizontalIcon);

export const ListIcon = {
  add: ListAdd,
  /** What a row waits on (the design's `attention` marks): a solid shield, a solid bubble, an "i", a pause. */
  approvalMark: ApprovalMark,
  replyMark: defineIcon("reply-mark", [
    [
      "path",
      {
        d: "M12 18.0012H15C18.2998 18.0012 19.9497 18.0012 20.9749 16.9761C22 15.951 22 14.3011 22 11.0012V9.50122C22 6.20139 22 4.55147 20.9749 3.52635C19.9497 2.50122 18.2998 2.50122 15 2.50122H9C5.70017 2.50122 4.05025 2.50122 3.02513 3.52635C2 4.55147 2 6.20139 2 9.50122V14.0012C2 14.4656 2 14.6978 2.02201 14.8931C2.20484 16.5158 3.48545 17.7964 5.10812 17.9792C5.30344 18.0012 5.53563 18.0012 6 18.0012V20.0819C6 20.9044 6 21.3157 6.26407 21.457C6.52814 21.5983 6.87033 21.3702 7.5547 20.914L12 18.0012Z",
        fill: "currentColor",
        stroke: "none",
        key: "bubble",
      },
    ],
  ]),
  attentionInfo: defineIcon("information-circle", InformationCircleIcon),
  paused: defineIcon("pause", PauseIcon),
  /** Restore to review (the design's RotateCcw). */
  restore: defineIcon("rotate-ccw", [
    [
      "path",
      {
        d: "M3.99219 2V5.13219C3.99219 5.42605 4.35943 5.55908 4.54746 5.33333C6.37759 3.2875 9.03718 2 11.9973 2C17.5173 2 21.9922 6.47715 21.9922 12C21.9922 15.9582 19.6937 19.3793 16.3592 21",
        key: "turn",
        stroke: "currentColor",
        strokeLinecap: "round",
        strokeLinejoin: "round",
        strokeWidth: "1.5",
      },
    ],
    [
      "path",
      {
        d: "M11.7269 22.0003C12.1938 22.0003 12.6533 21.9691 13.1033 21.9086M2.25756 8.66699C2.14516 9.06418 2.05696 9.4656 1.99219 9.86925M2.02676 13.5383C2.09706 13.9384 2.18863 14.3345 2.30071 14.7247M3.8251 17.9966C4.06343 18.35 4.32178 18.6902 4.59928 19.0149M7.42075 21.361C7.77446 21.5634 8.14261 21.7466 8.52446 21.9086",
        key: "dashes",
        stroke: "currentColor",
        strokeLinecap: "round",
        strokeLinejoin: "round",
        strokeWidth: "1.5",
      },
    ],
  ]),
  archive: ListArchive,
  unarchive: ListUnarchive,
  down: defineIcon("arrow-down-02", ArrowDown02Icon),
  choose: ListChoose,
  everyBot: defineIcon("grid-view", GridViewIcon),
  up: defineIcon("arrow-up-02", ArrowUp02Icon),
  disclose: ListDisclose,
  open: ListOpen,
  close: defineIcon("cancel-01", Cancel01Icon),
  remove: ListRemove,
  filter: defineIcon("filter", FilterIcon),
  grip: defineIcon("grip-vertical", GripVerticalIcon),
  newGroup: defineIcon("folder-add", FolderAddIcon),
  group: defineIcon("folder-01", Folder01Icon),
  leaveGroup: defineIcon("folder-open", FolderOpenIcon),
  /** Leave a conversation somebody else started (the design's Logout01). */
  leave: defineIcon("logout", Logout01Icon),
  chat: ListChat,
  more: ListMore,
  draft: ListDraft,
  pin: ListPin,
  details: ListDetails,
  check: defineIcon("tick-02", Tick02Icon),
};

/** The glyphs the new design's message tools draw, by the design's own names. */
export const MessageToolIcon = {
  copy: defineIcon("copy-01", Copy01Icon),
  quote: defineIcon("arrow-turn-backward", ArrowTurnBackwardIcon),
  more: defineIcon("more-horizontal", MoreHorizontalIcon),
  latest: defineIcon("arrow-down-02", ArrowDown02Icon),
  /** A finished job's Inspect work, the design's quiet Subthread action (its Message01). */
  subthread: ListChat,
};

/**
 * The glyphs a work item in a conversation draws in the new design: its Manage button and the rows of
 * its menu (prototype `mainActions.menu`), by the design's names.
 */
export const WorkIcon = {
  manage: ListChoose,
  review: ListChat,
  reply: ListDraft,
  later: IconClock,
  takeOver: defineIcon("user-switch", UserSwitchIcon),
  // The design's Redirect (`ArrowTurnDown` in its menu).
  redirect: defineIcon("arrow-turn-down", ArrowTurnDownIcon),
  open: ListOpen,
  stop: IconPlayerStop,
};

/**
 * The glyphs a conversation's head draws in the new design: its Chat options and Subthread options
 * (prototype `conversationMenu`) and its call (`#startCall`, `#voicePanel`), by the design's names.
 */
export const ChatIcon = {
  newSubthread: ListAdd,
  people: IconUsersGroup,
  tasks: IconChecklist,
  routines: IconRepeat,
  goals: IconTargetArrow,
  botSettings: ListDetails,
  globalSettings: defineIcon("settings-02", Settings02Icon),
  home: IconHome,
  back: IconChevronLeft,
  rename: ListDraft,
  pin: ListPin,
  move: ListDisclose,
  archive: ListArchive,
  unarchive: ListUnarchive,
  remove: ListRemove,
  /** Leave group, in a group somebody else owns (the design's Logout01). */
  leave: IconLogout,
  call: defineIcon("call-02", Call02Icon),
  computer: IconDeviceDesktop,
  canvas: IconCanvas,
  files: IconFolder,
  /** The head's gear, as a row on a phone. */
  conversationBot: IconSettings,
  captions: defineIcon("closed-caption", ClosedCaptionIcon),
  mic: IconMicrophone,
  micOff: IconMicrophoneOff,
  more: ListMore,
};
