import * as Array from "effect/Array";
import * as Schema from "effect/Schema";

// The part of Playwright's JSON report that says which project ran each test (`JSONReport`, `JSONReportSuite` and
// `JSONReportTest` in `playwright/types/testReporter.d.ts`). Suites nest, so the schema reads itself.
type ReportSuite = {
  readonly specs: ReadonlyArray<{ readonly tests: ReadonlyArray<ReportTest> }>;
  readonly suites?: ReadonlyArray<ReportSuite>;
};

type ReportTest = {
  readonly projectName: string;
  readonly status: string;
};

const ReportTest = Schema.Struct({ projectName: Schema.String, status: Schema.String });

const nested = Schema.suspend((): Schema.Codec<ReportSuite> => ReportSuite);

const ReportSuite: Schema.Codec<ReportSuite> = Schema.Struct({
  specs: Schema.Array(Schema.Struct({ tests: Schema.Array(ReportTest) })),
  suites: nested.pipe(Schema.Array, Schema.optionalKey),
});

export const PlaywrightReport = Schema.fromJsonString(Schema.Struct({ suites: Schema.Array(ReportSuite) }));

const testsIn = (suite: ReportSuite): ReadonlyArray<ReportTest> =>
  Array.appendAll(
    Array.flatMap(suite.specs, ({ tests }) => tests),
    Array.flatMap(suite.suites ?? [], testsIn),
  );

/** How many tests of `project` the report says ran, that is, were not skipped. */
export const ranIn = (report: typeof PlaywrightReport.Type, project: string) =>
  Array.length(
    Array.filter(
      Array.flatMap(report.suites, testsIn),
      ({ projectName, status }) => projectName === project && status !== "skipped",
    ),
  );
