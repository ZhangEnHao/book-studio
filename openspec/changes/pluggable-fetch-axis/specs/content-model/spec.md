# Spec Delta

## Purpose

Defines the cross-axis data contract: the record shapes every engine pack must produce, how content types are declared instead of hard-coded, what downstream stages may assume about missing fields, and where site-specific normalization is allowed to live.

## ADDED Requirements

### Requirement: Engine packs declare the content kinds they produce

A pack manifest SHALL declare the content kinds it can emit. The host SHALL validate emitted items against that declaration and SHALL accept declared kinds it does not itself know about, rendering them through a generic path. Emitting a kind outside the declaration MUST be reported as a pack contract violation.

#### Scenario: A declared but unknown kind is accepted

- **WHEN** a pack declares a content kind the host has no dedicated rendering for and emits an item of that kind
- **THEN** the item is archived and rendered through the generic path without failing the task

#### Scenario: An undeclared kind is rejected

- **WHEN** a pack emits an item whose kind is absent from its declaration
- **THEN** the task records a contract violation naming the pack, the kind and the item id

### Requirement: The canonical record is the only cross-axis contract

Every pack SHALL translate source-native payloads into the canonical item record before the host consumes them. The host MUST NOT require a pack to expose source-native field names, and downstream stages MUST read only canonical fields.

#### Scenario: Two packs with different native shapes feed the same stages

- **WHEN** two packs built for different sites both emit canonical records for the same task shape
- **THEN** deduplication, classification, ordering and book building behave identically for both, with no stage-level site branching

### Requirement: Missing optional fields are tolerated downstream

Optional canonical fields MAY be absent. Downstream stages SHALL treat absence as "unknown" rather than as an error, and MUST NOT drop an item solely because an optional field is missing. The only required fields are a stable identifier, a content kind, a URL and a title.

#### Scenario: An item without a timestamp

- **WHEN** an item arrives with no creation or update timestamp
- **THEN** it is archived, sorted as unknown by date-based rules, and excluded from the year range reported in book metadata

#### Scenario: An item without vote counts

- **WHEN** an item arrives with no vote count field
- **THEN** it remains in the book, is sorted as zero for vote-based rules, and ranking marks it with zero rather than omitting it

### Requirement: Normalization stays inside the pack

Pagination, request signing, authentication, field naming and comment-tree differences SHALL be resolved inside the engine pack that owns that site. The host MUST NOT contain conditional branches that identify a site, and a pack MUST NOT require the host to know how a site structures its responses.

#### Scenario: Adding a new site requires no host branch

- **WHEN** a pack for an additional site is installed and activated
- **THEN** no host source file needs a site-identifying condition, and the existing four pipeline axes are unchanged

### Requirement: Counts and ranges degrade without failing the book

Book metadata SHALL compute totals, per-kind counts and year ranges from whatever items exist, and SHALL mark a value as unknown when the underlying field is absent. Presenting an incomplete count MUST NOT abort book building.

#### Scenario: Book with a single undated item

- **WHEN** a task archives exactly one item without a date
- **THEN** the book is built, the year range is empty, and the per-kind counts still include that item
