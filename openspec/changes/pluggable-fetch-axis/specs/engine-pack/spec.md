# Spec Delta

## Purpose

Defines the contract between the host and a replaceable engine pack: how packs are discovered, how protocol compatibility and declared capabilities are negotiated, how a pack process is started, supervised and recovered, and how pack-declared parameters reach the engine.

## ADDED Requirements

### Requirement: Pack discovery reports why a pack is unusable

The host SHALL scan both the built-in `packs/` directory and the user data directory's `packs/` subdirectory, and SHALL report every directory containing a manifest as either usable or unusable with a machine-readable reason list. A pack directory that declares an unsupported major protocol version MUST be reported as unusable with the versions involved, never omitted silently.

#### Scenario: Incompatible major protocol is reported

- **WHEN** a pack manifest declares major protocol version `2` while the host supports `1`
- **THEN** discovery returns that pack marked unusable with a reason naming `2` and `1`, and the host log records the same reason

#### Scenario: Discovery with no packs at all

- **WHEN** neither pack directory contains a manifest
- **THEN** starting a task fails with a message that no engine pack was found, naming both scanned directories

### Requirement: Protocol versions negotiate by major and minor

A pack manifest SHALL declare its protocol as a major and minor version pair, and the host SHALL accept a legacy numeric declaration as major `1` with minor `0`. Major version equality SHALL be required; a greater minor version SHALL be accepted. Compatibility decisions MUST NOT depend on the pack's own `version` field.

#### Scenario: Legacy numeric protocol still loads

- **WHEN** a manifest declares `"protocol": 1`
- **THEN** the pack is treated as protocol `1.0` and remains selectable

#### Scenario: Newer minor version is accepted

- **WHEN** a manifest declares major `1` and minor `7` and the host supports minor `0`
- **THEN** the pack is usable

### Requirement: Runtime prerequisites are evaluated from the manifest

The host SHALL require a Python interpreter only when the pack's runtime command references the `{python}` placeholder, and SHALL require a Chrome-compatible browser only when the pack declares a browser capability. Availability MUST NOT require both interpreters for every pack, and the reported missing-prerequisite list SHALL name only what that pack actually needs.

#### Scenario: A Node-only pack is available without Chrome or Python

- **WHEN** a pack's runtime command references only `{node}` and declares no browser capability, and neither Python nor Chrome is installed
- **THEN** the pack is reported available with an empty missing list

#### Scenario: A Python pack without an interpreter

- **WHEN** a pack's runtime command references `{python}` and no usable Python 3.9+ is present
- **THEN** the pack is reported unavailable and the missing list contains the Python entry

#### Scenario: A browser-only capability without a browser

- **WHEN** a pack declares a browser login capability and no Chrome or Edge installation is found
- **THEN** the pack is reported unavailable and the missing list contains the browser entry

### Requirement: Declared capabilities gate host behaviour

The host SHALL consult the pack's declared source and feature lists before invoking a capability-dependent command or presenting a capability-dependent control. An undeclared feature MUST NOT be invoked, and the absence of a feature MUST be shown to the user as unsupported rather than as a failure.

#### Scenario: Comments are not fetched from a pack that does not declare them

- **WHEN** a task requests comments and the active pack does not declare the comments feature
- **THEN** the comments stage is skipped with a message that the pack does not support comments, and the task does not fail

#### Scenario: Login control follows the declaration

- **WHEN** the active pack does not declare a browser login feature
- **THEN** the settings view does not offer the login action for that pack

### Requirement: Pack-declared parameters reach the engine

A pack manifest MAY declare parameters with key, label, type, default and bounds. The host SHALL present these parameters with the pack's own labels and defaults, persist user values, and pass them to the engine process at start. A value outside a declared bound MUST be rejected with a message naming the parameter and the bound.

#### Scenario: Declared parameter is rendered and passed through

- **WHEN** the active pack declares a number parameter with default `2` and the user sets `5`
- **THEN** the settings view shows that label and default, and the engine process starts with the value `5` available under a parameter environment variable derived from the key

#### Scenario: Out-of-bound value is refused

- **WHEN** a value below a declared minimum is submitted
- **THEN** saving is refused and the message names the parameter and its minimum

### Requirement: Engine process failure is recovered before the task fails

When an engine process exits unexpectedly while a task is running, the host SHALL attempt a bounded number of restarts with increasing delay before surfacing an error to that task. The in-flight call that observed the death SHALL fail with a distinguishable engine-I/O error, and both the death and each restart attempt SHALL be recorded in the task log.

#### Scenario: One crash is recovered

- **WHEN** the engine process exits unexpectedly and a restart attempt succeeds inside the allowed bound
- **THEN** the task continues, and its log contains the exit and the successful restart

#### Scenario: Retries are exhausted

- **WHEN** the engine process keeps exiting until the restart bound is reached
- **THEN** the task fails with a message stating that the engine could not be started after the given number of attempts, and the log contains each attempt

### Requirement: Host runtime environment is site-neutral

Values passed to an engine process SHALL use neutral names that do not encode a particular site, with the previously used site-specific names retained only for a documented compatibility period. The host MUST NOT reference a specific pack directory by name in order to provide a capability.

#### Scenario: Offline rebuild of a non-Zhihu pack

- **WHEN** a book built by any pack is rebuilt offline and that pack declares a cover capability
- **THEN** cover composition goes through the pack's declared cover command, or falls back to the text cover page, without the host naming a specific pack
