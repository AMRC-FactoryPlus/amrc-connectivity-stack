// RFC 4.1.1 - Namespace
export interface Namespace {
  uri: string
  displayName: string
  isExtended?: boolean
  metadata?: Record<string, unknown>
}

// RFC 4.1.2/4.1.3 - Object Type
export interface ObjectType {
  elementId: string
  displayName: string
  description?: string
  namespaceUri: string
  schema: Record<string, unknown>
  // 1.0 fields
  sourceTypeId?: string
  version?: string | null
  related?: { relationshipType: string; types?: string[] } | null
  isExtended?: boolean
  metadata?: Record<string, unknown>
  schemaExtensions?: Record<string, unknown>
}

// RFC 4.1.4/4.1.5 - Relationship Type
export interface RelationshipType {
  elementId: string
  displayName: string
  description?: string
  namespaceUri: string
  reverseOf: string
  // 1.0 field
  relationshipId?: string
  isExtended?: boolean
  metadata?: Record<string, unknown>
}

// RFC 3.1.1 - Object Instance (Minimal)
export interface ObjectInstanceMinimal {
  elementId: string
  displayName: string
  typeId: string
  parentId: string | null
  isComposition: boolean
  namespaceUri: string
  // 1.0 fields
  isExtended?: boolean
  description?: string
  // metadata.sourceTypeId, lifted so the light catalog skeleton can carry it
  sourceTypeId?: string
}

// RFC 3.1.1 + 3.1.2 - Object Instance (Full)
export interface ObjectInstance extends ObjectInstanceMinimal {
  relationships?: Record<string, unknown>
  // Populated when the object is returned via POST /objects/related (envelope field)
  sourceRelationship?: string
  // Full metadata object passthrough (sourceTypeId, system, etc.)
  metadata?: Record<string, unknown>
  schemaExtensions?: Record<string, unknown>
}

// Vendor extension POST /objects/related-by-type: one source element and the
// objects it reaches through the requested relationship type.
export interface RelatedByTypeEntry {
  sourceId: string
  related: ObjectInstance[]
}

// Server capabilities matrix from GET /info (mandatory in 1.0 ServerInfo).
// All fields optional defensively.
export interface ServerCapabilities {
  // ACS: the history limits are the server's own, beside the i3X 1.0 flags.
  query?: { history?: boolean; historyMaxValues?: number; historyMaxRangeMs?: number }
  update?: { current?: boolean; history?: boolean }
  subscribe?: { stream?: boolean }
}

// RFC 4.2.1.1 - Last Known Value
export interface LastKnownValue {
  elementId: string
  value: Record<string, unknown>
  parentId: string | null
  // isComposition was removed from value responses (spec commit 32be7d7);
  // clients should infer composition from presence of the `components` field instead.
  isComposition?: boolean
  namespaceUri: string
  dataType?: string
  timestamp?: string
  quality?: string
  components?: Record<string, { value: unknown; quality?: string; timestamp?: string }>
  // Set when the server returned HTTP 206 (server-imposed limit truncated
  // the composition tree); carries responseDetail.detail explaining the limit
  partialDetail?: string
  // Untouched HTTP response body for this value request (full envelope), retained
  // so the detail pane can offer a "Raw" view alongside the parsed value.
  rawResponse?: unknown
}

// RFC 4.2.1.2 - Historical Value
export interface HistoricalValue {
  elementId: string
  value: Record<string, unknown> | Array<Record<string, unknown>>
  timestamp: string
  parentId: string | null
  isComposition?: boolean
  namespaceUri: string
  dataType?: string
  partialDetail?: string // ACS: the server cut the values short
}

// Subscription types
export interface SubscriptionSummary {
  subscriptionId: number
  created: string
}

export interface GetSubscriptionsResponse {
  subscriptionIds: SubscriptionSummary[]
}

export interface CreateSubscriptionResponse {
  subscriptionId: string
  message: string
}

export interface SyncResponseItem {
  elementId: string
  value: unknown
  timestamp: string | null
  quality: string | null
  [key: string]: unknown
}

// Batch response types
export interface BatchResult<T> {
  elementId: string
  success: boolean
  data?: T
  error?: string
}

export interface BatchResponse<T> {
  results: BatchResult<T>[]
  totalRequested: number
  totalSuccess: number
  totalFailed: number
}
