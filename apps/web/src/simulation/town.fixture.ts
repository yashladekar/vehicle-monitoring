import type { OsmElement } from "./osm-network";

/** Where the test town is. */
export const TOWN = { lat: 18.59, lng: 73.74 };
export const SIZE = 7;
export const BLOCK_DEG = 0.0045;

/**
 * A small town as OpenStreetMap describes one: a grid whose middle avenue is divided into two
 * one-way roads 20 m apart, plus a one-way road that leads out and never comes back.
 */
export function town(): OsmElement[] {
  const ways: OsmElement[] = [];
  const at = (row: number, col: number) => ({
    lat: TOWN.lat + (row - SIZE / 2) * BLOCK_DEG,
    lon: TOWN.lng + (col - SIZE / 2) * BLOCK_DEG,
  });
  const way = (nodes: [number, { lat: number; lon: number }][], tags: Record<string, string>) =>
    ways.push({
      type: "way",
      id: ways.length + 1,
      nodes: nodes.map(([id]) => id),
      geometry: nodes.map(([, p]) => p),
      tags,
    });
  const id = (row: number, col: number) => row * 100 + col;
  const span = [...Array(SIZE + 1).keys()];
  const middle = 4;
  const north = (col: number) => {
    const p = at(middle, col);
    return { ...p, lat: p.lat + 0.00018 };
  };
  for (const row of span) {
    const eastbound = span.map((col) => [id(row, col), at(row, col)] as [number, { lat: number; lon: number }]);
    if (row !== middle) way(eastbound, { highway: "tertiary", name: `Street ${row}` });
    else {
      way(eastbound, { highway: "primary", name: "Avenue", oneway: "yes" });
      way(
        span.map((col) => [9000 + col, north(col)] as [number, { lat: number; lon: number }]).toReversed(),
        { highway: "primary", name: "Avenue", oneway: "yes" },
      );
    }
  }
  for (const col of span)
    way(
      span.flatMap((row) => {
        const own: [number, { lat: number; lon: number }] = [id(row, col), at(row, col)];
        return row === middle
          ? [own, [9000 + col, north(col)] as [number, { lat: number; lon: number }]]
          : [own];
      }),
      { highway: "secondary", name: `Road ${col}` },
    );
  way([[id(0, 0), at(0, 0)], [7777, at(-1, -1)]], { highway: "primary", oneway: "yes", name: "Way out" });
  ways.push({ type: "node", id: id(middle, 3), ...at(middle, 3) });
  return ways;
}
