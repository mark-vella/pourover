import * as Array from "effect/Array";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as String from "effect/String";

import { describe, expect, it } from "@effect/vitest";

import type { NativeObservation } from "../domain-placement/NativeObservation.ts";
import { EU_FINAL, euRecoveryViolations, idsOf } from "../domain-placement/Recovery.ts";

const historical = `
p1-eu ArmTimerPolicy Counter/c-1 eu dd0edb20fbfff062666caf3751be47d49b32fb556fe312c43289eacdc1295acb
p1-eu CounterAggregate c-1 eu 919442b8c7a8bfdf3b5e9cb2694b730559d5159c1e4bf6d7ec8f8bb99b660a7f
p1-eu CounterCardStream c-1 eu 7fc51f2bce9bf016d3657f379bd000721b7320de1669eb8a67d735d7cd177a24
p1-eu CounterCardsProjection c-1 eu 2d0b104752b7ff450b5c8d61a4356f521b9968cf5dbffa5e9999d60e152eb9ce
p1-eu CounterTotalView c-1 eu ec0a05125db6670653c0a821b8fe2f88ac37fde228cf7cbc50f0d1209c618241
p1-eu EchoAggregate c-1 eu d58d859fd2d9758bdeff7bbc9ad9fcf0843de6a9994caf88d4c3a1a51e0cb5a9
p1-eu MirrorFirstWorkflow c-1 eu 73e84a20427334fefec3b47322d6c6e02a8c7bb0568927f500fb334bd7097d68
p1-eu StartMirrorPolicy Counter/c-1 eu 8875a5084ad63860fae24080569b08debc4160c856989b2a34e80b7c095bb20d
p1-eu TimerAggregate c-1 eu 029df2545741855daafdabf4f97685292425ff82c14906cf2b27214183aea00e
p2-unrestricted ArmTimerPolicy Counter/c-1 None cc0d208f8187eaf1aa96cab5b200aaf5f3be89a25860053275801b18104d9f0c
p2-unrestricted CounterAggregate c-1 None 8abc0bc49dbb5631f62dd5321088b3d78f8960a8cd99cfbfb52ce44f9b7f5840
p2-unrestricted CounterCardStream c-1 None 19b785f15aaa800618ce542b3ed9c563d7e1214c00ee704aa4920fe6f2d3685c
p2-unrestricted CounterCardsProjection c-1 None 3d30e99934955dec34fbabd1f2a1f3f535848ebcae180043c85c4af8bda9e275
p2-unrestricted CounterTotalView c-1 None 911e57b91b32c69714bfc64ac2c76ec28b7d4d833b9e62171050ed80e09db6f9
p2-unrestricted EchoAggregate c-1 None 8879c008987e0f597dfc20500345bebb236441480c56c89375f778b91fc99c35
p2-unrestricted MirrorFirstWorkflow c-1 None d243294a30cd4b906409c37ed17d679452122b9306051c9e486b3a307452be8c
p2-unrestricted StartMirrorPolicy Counter/c-1 None 85a2a4fa1fe10d910d30215d37f2ee00af96f7a05bd9e3ec9f822b6f1847db93
p2-unrestricted TimerAggregate c-1 None dcafb038f6d5ce2a46112e61256d6719074d580702a87297de50fd4b3ef1784e
p3-eu ArmTimerPolicy Counter/c-1 eu dd0edb20fbfff062666caf3751be47d49b32fb556fe312c43289eacdc1295acb
p3-eu ArmTimerPolicy Counter/c-3 eu 62d699b23b93978e96fc5dc1a901ba179c9eb7514dcafa052ade74f399c3a01f
p3-eu CounterAggregate c-1 eu 919442b8c7a8bfdf3b5e9cb2694b730559d5159c1e4bf6d7ec8f8bb99b660a7f
p3-eu CounterAggregate c-3 eu 6e1d040cf17dad134ecbac02245bda278af28b9bcfc0dcf037574bc50d2e1d97
p3-eu CounterCardStream c-1 eu 7fc51f2bce9bf016d3657f379bd000721b7320de1669eb8a67d735d7cd177a24
p3-eu CounterCardsProjection c-1 eu 2d0b104752b7ff450b5c8d61a4356f521b9968cf5dbffa5e9999d60e152eb9ce
p3-eu CounterCardsProjection c-3 eu edace061d0cfb3ed07af3bc2591104cada183e3f749d964a0b5bd032b95eeb6f
p3-eu CounterTotalView c-1 eu ec0a05125db6670653c0a821b8fe2f88ac37fde228cf7cbc50f0d1209c618241
p3-eu CounterTotalView c-3 eu b6bf9535fa950f2591f481a0c96a881055af55532220aee6520ca15aee81ad60
p3-eu EchoAggregate c-3 eu 1ddaebf21fbd552ddad36510cc228474c09c33cc5b78ae4e3c4bdc5e183ea224
p3-eu MirrorFirstWorkflow c-3 eu ac420086a660051a28ec0f4271fec9a31d8da5b70fec57b94c38abc5165cacbd
p3-eu StartMirrorPolicy Counter/c-1 eu 8875a5084ad63860fae24080569b08debc4160c856989b2a34e80b7c095bb20d
p3-eu StartMirrorPolicy Counter/c-3 eu c47e44b5250a89af9d5438ee6816c049f71f17604918906ed0e8af5dec5a4e2e
p3-eu TimerAggregate c-1 eu 029df2545741855daafdabf4f97685292425ff82c14906cf2b27214183aea00e
p3-eu TimerAggregate c-3 eu bee10d5ab2928f6851a4d9063090c0ce98858086c7209734dade433fc9a339d6
p4-ignored CounterAggregate c-1 None 8abc0bc49dbb5631f62dd5321088b3d78f8960a8cd99cfbfb52ce44f9b7f5840
p4-ignored CounterCardStream c-1 None 19b785f15aaa800618ce542b3ed9c563d7e1214c00ee704aa4920fe6f2d3685c
`;

const observed: ReadonlyArray<NativeObservation> = Function.pipe(
  historical,
  String.trim,
  String.split("\n"),
  Array.map((line) => {
    const [phase, className = "", key = "", jurisdiction = "", id = ""] = String.split(line, " ");

    return {
      phase,
      className,
      key,
      inObject: true,
      id,
      idName: key,
      jurisdiction: jurisdiction === "None" ? null : jurisdiction,
    };
  }),
);

const inPhase = (phase: string) => Array.filter(observed, (o) => o.phase === phase);

const receipt = { stream: "Counter/c-1", version: 1, reply: { total: 2 } };

const recovered = (observations: ReadonlyArray<NativeObservation>) =>
  euRecoveryViolations(
    { receipt, ids: idsOf(observed, "p1-eu") },
    { firstFrame: 5, snapshot: EU_FINAL, receipt, observations },
  );

const original = (className: string) =>
  Option.match(
    Array.findFirst(inPhase("p1-eu"), (o) => o.className === className),
    {
      onNone: () => [],
      onSome: (found) => [{ ...found, phase: "p3-eu" }],
    },
  );

describe("EU recovery gate", () => {
  it("fails the historical run, which never re-observed the original Echo and MirrorFirst objects", () => {
    expect(recovered(inPhase("p3-eu"))).toEqual([
      "EchoAggregate c-1 not observed",
      "MirrorFirstWorkflow c-1 not observed",
    ]);
  });

  it("passes only when every original class and key reports its original native id again", () => {
    const complete = [...inPhase("p3-eu"), ...original("EchoAggregate"), ...original("MirrorFirstWorkflow")];

    expect(recovered(complete)).toEqual([]);
    expect(recovered(Array.filter(complete, (o) => !(o.className === "EchoAggregate" && o.key === "c-1")))).toEqual([
      "EchoAggregate c-1 not observed",
    ]);
    expect(
      recovered(Array.filter(complete, (o) => !(o.className === "MirrorFirstWorkflow" && o.key === "c-1"))),
    ).toEqual(["MirrorFirstWorkflow c-1 not observed"]);
  });

  it("refuses a different object, or one outside eu, under an original key", () => {
    const complete = [...inPhase("p3-eu"), ...original("EchoAggregate"), ...original("MirrorFirstWorkflow")];

    const moved = Array.map(complete, (o) =>
      o.className === "EchoAggregate" && o.key === "c-1" ? { ...o, id: "1ddaebf2-another-object" } : o,
    );

    const unrestricted = Array.map(complete, (o) =>
      o.className === "TimerAggregate" && o.key === "c-3" ? { ...o, jurisdiction: null } : o,
    );

    expect(recovered(moved)).toEqual(["EchoAggregate c-1 not the same eu object"]);
    expect(recovered(unrestricted)).toEqual(["TimerAggregate c-3 jurisdiction null"]);
  });

  it("reports the ignored-option phase's stale state, receipt and objects", () => {
    expect(
      euRecoveryViolations(
        { receipt, ids: idsOf(observed, "p1-eu") },
        {
          firstFrame: 9,
          snapshot: { view: 9, card: [7, 2], echo: 7, rings: 2 },
          receipt: { stream: "Counter/c-1", version: 2, reply: { total: 9 } },
          observations: inPhase("p4-ignored"),
        },
      ),
    ).toEqual([
      "first frame 9",
      'snapshot {"view":9,"card":[7,2],"echo":7,"rings":2}',
      'receipt {"stream":"Counter/c-1","version":2,"reply":{"total":9}}',
      "ArmTimerPolicy Counter/c-1 not observed",
      "CounterAggregate c-1 not the same eu object",
      "CounterCardStream c-1 not the same eu object",
      "CounterCardsProjection c-1 not observed",
      "CounterTotalView c-1 not observed",
      "EchoAggregate c-1 not observed",
      "MirrorFirstWorkflow c-1 not observed",
      "StartMirrorPolicy Counter/c-1 not observed",
      "TimerAggregate c-1 not observed",
      "CounterAggregate c-1 jurisdiction null",
      "CounterCardStream c-1 jurisdiction null",
    ]);
  });
});
