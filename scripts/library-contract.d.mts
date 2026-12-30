export declare const API_VERSION: string;

export declare const LIBRARY_CATEGORIES: readonly [
  "commentaries",
  "church-fathers",
  "creeds",
  "study-notes",
  "xrefs",
];

export declare const LIBRARY_PASSAGE_TARGETS: readonly [
  "artifacts",
  "notes",
  "xrefs",
  "chains",
  "marks",
  "reads",
];

export declare const LIBRARY_API_LIMITS: {
  readonly maxQueryLength: 512;
  readonly maxInlineLeafBytes: 65536;
  readonly maxPostBodyBytes: 98304;
  readonly maxChaptersPerQuery: 12;
  readonly maxPackFilesPerQuery: 12;
  readonly maxPackIdsPerQuery: 24;
  readonly maxRawBytesEvaluated: 8388608;
  readonly maxLimit: 500;
  readonly defaultLimit: 100;
  readonly maxLexiconLimit: 100;
  readonly defaultLexiconLimit: 25;
  readonly maxInterlinearVerses: 176;
  readonly getRateLimitPerMinute: 60;
  readonly postRateLimitPerMinute: 20;
};

export declare const LIBRARY_CORS: {
  readonly allowOrigin: "*";
  readonly allowMethods: string;
  readonly allowHeaders: string;
  readonly maxAge: string;
};

export declare const PUBLIC_MCP_TOOL_NAMES: readonly string[];
export declare const PRIVATE_MCP_TOOL_NAMES: readonly string[];
