// Every string of the setup wizard and the status page, in one place so the UI can be translated
// later (ADR-057). Plain words: the reader may never have heard of an API or a model.

export const LANGUAGES: Array<[code: string, name: string]> = [
  ["en", "English"],
  ["it", "Italiano"],
  ["es", "Español"],
  ["fr", "Français"],
  ["de", "Deutsch"],
  ["pt", "Português"],
  ["nl", "Nederlands"],
  ["pl", "Polski"],
  ["sv", "Svenska"],
  ["da", "Dansk"],
  ["no", "Norsk"],
  ["fi", "Suomi"],
  ["cs", "Čeština"],
  ["ro", "Română"],
  ["el", "Ελληνικά"],
  ["tr", "Türkçe"],
  ["ru", "Русский"],
  ["uk", "Українська"],
  ["ja", "日本語"],
  ["zh", "中文"],
  ["ko", "한국어"],
  ["ar", "العربية"],
  ["hi", "हिन्दी"]
];

export const AUDIENCES = [
  "Curious beginners",
  "Hobbyists who know the basics",
  "Professionals of the field",
  "Experts and specialists"
];

export const TONES = [
  "Friendly and clear",
  "Practical and direct",
  "Technical and precise",
  "Warm and personal"
];

export const WEEKDAY_NAMES: Array<[code: string, name: string]> = [
  ["mon", "Mon"],
  ["tue", "Tue"],
  ["wed", "Wed"],
  ["thu", "Thu"],
  ["fri", "Fri"],
  ["sat", "Sat"],
  ["sun", "Sun"]
];

export const WIZARD = {
  title: "Set up your blog",
  intro: "Five short steps. Everything can be changed later in Settings.",
  stepOf: (step: number, total: number) => `Step ${step} of ${total}`,
  back: "Back",
  next: "Save and continue",
  skip: "Skip the wizard, I will use Settings",
  saved: "Saved.",
  blog: {
    title: "Your blog",
    intro: "Tell the agent what to write about. It finds topics on these subjects by itself.",
    language: "Language of the articles",
    subjects: "Subjects",
    subjectsHint:
      'One per line, as you would describe them to a friend: "analog photography", "home recording".',
    subjectsMissing: "Write at least one subject.",
    audience: "Who reads it",
    tone: "Tone",
    excluded: "Never write about (optional)",
    excludedHint: "One per line."
  },
  ai: {
    title: "Artificial intelligence",
    intro:
      "The agent writes with an AI service that you choose and pay directly. Your key is stored encrypted and never shown again.",
    provider: "Service",
    openrouter: "OpenRouter (recommended): one key, hundreds of models, pay per use.",
    openrouterKey: "OpenRouter key",
    openrouterHint: "Create one at openrouter.ai/keys, add a few dollars of credit, paste it here.",
    openai: "Another OpenAI-compatible service (OpenAI, Azure, Groq, LM Studio...).",
    openaiUrl: "Address of the API (up to the version, e.g. https://api.openai.com/v1)",
    openaiKey: "Key (leave empty for a local server)",
    openaiModel: "Model name",
    ollama: "Ollama on your own computer (free, slower, needs a capable machine).",
    ollamaUrl: "Ollama address (from inside the container, e.g. http://192.168.1.10:11434)",
    ollamaModel: "Model name (e.g. llama3.1)",
    keyKept: "A key is already stored; leave empty to keep it.",
    quality: "Quality",
    perArticle: (usd: string) => `about ${usd} per article`,
    perMonth: (usd: string) => `≈ ${usd} a month at your rhythm`,
    noPrices: "Prices could not be read right now; the estimate appears later.",
    test: "Test the connection",
    testOk: (detail: string) => `It works: ${detail}`,
    testFailed: (detail: string) => `It does not work yet: ${detail}`
  },
  publish: {
    title: "Where to publish",
    intro: "Where finished articles go.",
    wordpress: "WordPress",
    wordpressUrl: "Address of your blog (e.g. https://myblog.com)",
    wordpressUser: "Your WordPress username",
    wordpressPassword: "Application password",
    wordpressGuide: [
      "In WordPress, open Users → Profile.",
      'Scroll to "Application Passwords", type "OpenBlogAgent" and press "Add New Application Password".',
      "Copy the password it shows (spaces included) and paste it here."
    ],
    ghost: "Ghost",
    ghostUrl: "Address of your blog (e.g. https://myblog.com)",
    ghostKey: "Admin API key",
    ghostGuide: [
      "In Ghost Admin, open Settings → Integrations → Add custom integration.",
      'Name it "OpenBlogAgent" and copy the "Admin API key".'
    ],
    files: "Only files (Markdown), for static sites or to copy by hand.",
    filesHint: "Articles are saved in the data volume, folder articles/.",
    test: "Test the connection",
    imagesTitle: "Cover images (optional)",
    imagesIntro:
      "Every article gets a free cover photo with its credit and license, from Openverse, with nothing to set up. A free key adds more photos; a Cloudflare account can draw an image when no photo fits.",
    imagesStrategy: "Cover images",
    imagesStockThenAi: "Photos; draw one with AI when none fits",
    imagesStock: "Photos only",
    imagesAi: "Always drawn with AI",
    imagesOff: "No cover images",
    imagesKeysGuide: [
      'Pexels: free key at https://www.pexels.com/api/ (sign up, then "Your API key").',
      "Unsplash: free access key at https://unsplash.com/developers (New Application). Not used with WordPress, whose cover images must be copies."
    ],
    pexelsKey: "Pexels API key",
    unsplashKey: "Unsplash access key",
    cloudflareGuide: [
      "AI images: create a free Cloudflare account at https://dash.cloudflare.com/sign-up.",
      "Copy the Account ID shown on the account's home page.",
      'Open My Profile → API Tokens → Create Token, use the "Workers AI" template and copy the token.'
    ],
    cloudflareAccount: "Cloudflare account ID",
    cloudflareToken: "Cloudflare API token",
    statsTitle: "Statistics (optional)",
    statsIntro:
      "With statistics the agent learns which subjects and kinds of article your readers like, and writes more of them. Both parts are optional and free; without them nothing changes.",
    trackerGuide: [
      "Counter: every article gets an invisible 1-pixel image served by this container. It uses no cookies and stores only how many times each article was seen per day, never who.",
      "It needs this container to be reachable from the internet on one path only, /t/ (for example with a Cloudflare Tunnel or your router's reverse proxy pointing at port 3000, limited to /t/). The rest of this dashboard stays private: on that address only the counter answers.",
      "Write that public address here, for example https://stats.myblog.com. Articles published from now on are counted."
    ],
    trackerUrl: "Public address of the counter",
    searchConsoleGuide: [
      "Google Search Console tells which searches show your blog. Your site must already be a property there: https://search.google.com/search-console.",
      "In https://console.cloud.google.com create a project (or pick one), open APIs & Services → Library and enable the Google Search Console API.",
      "Open IAM & Admin → Service Accounts → Create service account (no role needed), then Keys → Add key → JSON: a file is downloaded.",
      "In Search Console open Settings → Users and permissions → Add user, paste the service account's e-mail (it ends in iam.gserviceaccount.com) with Restricted permission.",
      "Write the property as Search Console shows it (sc-domain:myblog.com for a domain property, or the full https:// address) and paste the whole JSON file below."
    ],
    searchConsoleSite: "Search Console property",
    searchConsoleKey: "Service account key (the JSON file's content)",
    searchConsoleTest: "Test Search Console"
  },
  rhythm: {
    title: "Rhythm and budget",
    intro: "How often to publish, and the most the AI may cost in a month.",
    perWeek: "Articles per week",
    days: "On these days",
    time: "From this time",
    timezone: (zone: string) => `Times are in your time zone: ${zone}.`,
    cap: "Monthly budget for the AI service, in US dollars",
    capHint: (estimate: string | null) =>
      estimate
        ? `Your rhythm with the chosen quality costs about ${estimate} a month. When the budget is used up, the agent waits for the next month.`
        : "When the budget is used up, the agent waits for the next month.",
    policy: "When an article is ready",
    auto: "Publish it automatically (it passed every check)",
    drafts: "Keep it as a draft for me to approve"
  },
  start: {
    title: "Try it and start",
    intro:
      "Write one test article now, with your settings, to see the result. It is not published and not kept.",
    topic: "Topic of the test article",
    write: "Write a test article",
    writing: "Writing… this takes a minute or two.",
    cost: (actual: string, estimate: string | null) =>
      estimate ? `It cost ${actual} (estimate: ${estimate}).` : `It cost ${actual}.`,
    passed: "It passed every check: this is what your readers would get.",
    parked: "It did not pass every check: the agent would revise it or skip the topic.",
    failed: (message: string) => `The test failed: ${message}`,
    launch: "Start the autopilot",
    launchHint:
      "The agent will now look for topics and publish on the days you chose. You can pause it at any time from the home page."
  }
} as const;

export const HOME = {
  title: "Home",
  on: "Autopilot is on",
  off: "Autopilot is paused",
  pause: "Pause",
  resume: "Resume",
  next: (when: string) => `Next article: ${when}`,
  nextAny: "The next article starts at the next check.",
  month: (spent: string, cap: string | null) =>
    cap ? `Spent this month: ${spent} of ${cap}` : `Spent this month: ${spent}`,
  waiting: (detail: string) => `Waiting: ${detail}`,
  selfPaused: (detail: string, needsUser: boolean) =>
    needsUser
      ? `Paused until you fix this: ${detail}`
      : `Paused by itself: ${detail}. It checks again at every interval and resumes when things work.`,
  problems: "Needs your attention",
  allGood: "Nothing needs your attention.",
  activity: "What the autopilot decided",
  recent: "Latest articles",
  none: "No articles yet.",
  wizard: "Open the setup wizard"
} as const;

/** The blog page: the editorial profile the agent built from the subjects (ADR-060). */
export const BLOG = {
  title: "Your blog",
  intro:
    "What the agent understood of your blog from its subjects. It uses this to find topics and to write. Change the subjects in Settings; the profile is rebuilt by itself.",
  state: {
    current: "Up to date",
    no_subjects: "No subjects yet: name what the blog is about in Settings.",
    missing: "Not built yet: it is built at the next check.",
    settings_changed: "The subjects changed: it is rebuilt at the next check.",
    expired: "Over a month old: it is refreshed at the next check."
  } as Record<string, string>,
  failed: (error: string) => `The last attempt failed: ${error}`,
  regenerate: "Rebuild now",
  rebuilt: "Profile rebuilt.",
  audience: "Readers",
  tone: "Tone",
  style: "Style of the published articles",
  excluded: "Never written about",
  subtopics: "Subtopics",
  keywords: "Searches",
  questions: "Reader questions",
  angles: "Angles",
  built: (when: string, version: number) => `Version ${version}, built ${when}`,
  sources: "Where topics come from",
  sourcesIntro:
    "Besides Wikipedia, the agent finds the feeds of sites about your subjects, keeps those that stay on topic and drops those that fail or drift. Nothing to set up.",
  sourcesOff: "Automatic sources are off (OPENBLOG_RESEARCH_AUTO_SOURCES) or no subjects are set.",
  noFeeds: "No feeds found yet: they are looked for at every check.",
  feed: (entries: number, subject: string | null) =>
    `${entries} on-topic article${entries === 1 ? "" : "s"} at the last read${subject ? ` · ${subject}` : ""}`,
  dropped: "Dropped",
  file: (path: string) => `Also read: the sources file ${path}`
} as const;

export const CALENDAR = {
  title: "Calendar",
  intro:
    "When articles go live. The agent writes ahead and keeps a few verified articles ready, so a slot is filled even if the AI service is down for a day. Read-only: the rhythm is set in the setup.",
  off: "The calendar is off: it runs when the autopilot publishes automatically and a weekly rhythm is set (OPENBLOG_CALENDAR_BUFFER above 0).",
  buffer: (ready: number, size: number) => `${ready} of ${size} articles ready ahead`,
  timezone: (zone: string) => `Times in ${zone}`,
  slots: "Next slots",
  free: "Free: the next ready article takes it",
  ready: "Ready, waiting for a slot",
  noReady: "Nothing ready yet: the next check writes one.",
  recent: "Recently published",
  noRecent: "Nothing published through the calendar yet.",
  news: "news",
  status: {
    ready: "Ready",
    scheduled: "Scheduled",
    published: "Published",
    reverted: "Taken back",
    discarded: "Discarded"
  } as Record<string, string>
} as const;

export const STATS = {
  title: "Performance",
  intro:
    "How the articles do, from the anonymous counter in each article and from Google Search Console. The agent writes more on the subjects and in the article types that work, and turns searches the blog shows up for into topics.",
  off: "No statistics yet: set the public address of the counter or connect Search Console in Settings, Statistics (or in the setup's publishing step).",
  tracker: (on: boolean) => (on ? "Counter: on" : "Counter: off"),
  searchConsole: (on: boolean) => (on ? "Search Console: connected" : "Search Console: off"),
  lastRead: (when: string, rows: number) => `Last read ${when}, ${rows} rows`,
  readFailed: (error: string) => `The last read failed: ${error}`,
  articles: (days: number) => `Articles, last ${days} days`,
  noArticles: "No published articles yet.",
  columns: ["Article", "Subject", "Type", "Views", "Search clicks", "Impressions", "Per day"],
  learned: "What the agent learned",
  notEnough: (min: number) =>
    `Not enough data yet: at least ${min} articles live for 3 days with some visits. Until then the choice of topics is unchanged.`,
  subjects: "Subjects",
  types: "Article types",
  weight: (weight: number, articles: number) =>
    `×${weight} (${articles} article${articles === 1 ? "" : "s"})`,
  opportunities: "Searches without an article",
  opportunitiesIntro:
    "Google showed the blog for these searches, but no article is about them: the agent adds the best ones as topics, a few a day.",
  noOpportunities: "None at the moment.",
  opportunity: (impressions: number, position: number) =>
    `${impressions} impressions, average position ${position}`
} as const;
