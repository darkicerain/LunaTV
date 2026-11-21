import {
  existingKeysWithEpisodes,
  selectClusterMembers,
} from "@/lib/catalog/cluster-supplement";

describe("existingKeysWithEpisodes", () => {
  it("只把带集数的结果视为已存在", () => {
    const have = existingKeysWithEpisodes([
      { source: "ok", id: "1", episodes: [{ name: "1", url: "u" }] },
      { source: "lz", id: "2", episodes: [] },
      { source: "dy", id: "3", episodes: undefined as unknown as unknown[] },
    ]);
    expect([...have]).toEqual(["ok|1"]);
  });

  it("空输入返回空集合", () => {
    expect(existingKeysWithEpisodes([]).size).toBe(0);
  });
});

describe("selectClusterMembers", () => {
  const members = [
    { sourceKey: "lz", vodId: "9", episodeCount: 47 },
    { sourceKey: "bf", vodId: "5", episodeCount: 48, state: "active" },
    { sourceKey: "dy", vodId: "7", episodeCount: 46, state: "merged" },
    { sourceKey: "ok", vodId: "1", episodeCount: 48 },
    { sourceKey: "cc", vodId: "3", episodeCount: 45 },
  ];

  it("排除 merged 成员与已有结果", () => {
    const have = existingKeysWithEpisodes([{ source: "lz", id: "9", episodes: [1] }]);
    const picked = selectClusterMembers(members, have);
    expect(picked.map((m) => `${m.sourceKey}|${m.vodId}`)).toEqual([
      "bf|5",
      "ok|1",
      "cc|3",
    ]);
  });

  it("按集数降序并遵守上限", () => {
    const picked = selectClusterMembers(members, new Set<string>(), 2);
    expect(picked).toHaveLength(2);
    expect(picked[0].episodeCount).toBe(48);
    expect(picked[1].episodeCount).toBe(48);
  });

  it("episodeCount 缺失时按 0 排序不报错", () => {
    const picked = selectClusterMembers(
      [{ sourceKey: "a", vodId: "1" }, { sourceKey: "b", vodId: "2", episodeCount: 3 }],
      new Set<string>()
    );
    expect(picked.map((m) => m.sourceKey)).toEqual(["b", "a"]);
  });
});
