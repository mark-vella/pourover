---
name: effect-service-module-layout
subject: Modules that declare new Effect services.
requirement: "Each new Effect service lives in a file named for its capability
  and declares, in order: the service interface `I<CapabilityName>`, the
  contextual service class, the constructor `make<CapabilityName>`,
  and the dependency-preserving `<capabilityName>Layer`. Leave service
  dependencies in the layer's requirement channel so the composition root and
  tests select implementations with `Layer.provide`. Every exported
  symbol includes the capability name, and the same capability name is used
  consistently across all of them."
applicability: When a capability defines a dedicated in-memory or fake test
  implementation, export it as `<capabilityName>TestLayer` crossing the same
  service interface with complete, behaviorally honest behavior. Symbol names
  use the natural capability name, which need not end in `Service`, and avoid
  `Tag`.
purpose: Makes every service discoverable by name and wired the same way.
---
```ts
export interface IIssueService { readonly findIssue: (id: IssueId) => Effect.Effect<Issue, IssueNotFound> }
export class IssueService extends Context.Service<IssueService, IIssueService>()("@app/IssueService") {}
export const makeIssueService = Effect.gen(function* () { /* ... */ });
export const issueServiceLayer = Layer.effect(IssueService, makeIssueService);
```