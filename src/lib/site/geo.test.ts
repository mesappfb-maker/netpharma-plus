// @vitest-environment node
import { describe, expect, it } from "vitest";
import { formatDistanceKm, haversineKm, mapsPointUrl, parseCoordinate, parseGeoPoint } from "./geo";

describe("parseCoordinate", () => {
  it("accepte les nombres valides, la virgule et les espaces", () => {
    expect(parseCoordinate("-4.325", 90)).toBeCloseTo(-4.325);
    expect(parseCoordinate(" 15,322 ", 180)).toBeCloseTo(15.322);
    expect(parseCoordinate("0", 90)).toBe(0);
  });

  it("rejette vide, texte et hors limites", () => {
    expect(parseCoordinate("", 90)).toBeNull();
    expect(parseCoordinate("abc", 90)).toBeNull();
    expect(parseCoordinate("95", 90)).toBeNull();
    expect(parseCoordinate("-181", 180)).toBeNull();
    expect(parseCoordinate("Infinity", 180)).toBeNull();
  });
});

describe("parseGeoPoint", () => {
  it("exige latitude et longitude complètes", () => {
    expect(parseGeoPoint("-4.325", "15.322")).toEqual({ latitude: -4.325, longitude: 15.322 });
    expect(parseGeoPoint("", "15.322")).toBeNull();
    expect(parseGeoPoint("-4.325", "")).toBeNull();
    expect(parseGeoPoint("", "")).toBeNull();
  });
});

describe("haversineKm", () => {
  it("renvoie 0 pour deux points identiques", () => {
    expect(haversineKm({ latitude: -4.325, longitude: 15.322 }, { latitude: -4.325, longitude: 15.322 })).toBe(0);
  });

  it("calcule une distance connue (Kinshasa centre → aéroport N'djili, env. 15 km)", () => {
    const centre = { latitude: -4.325, longitude: 15.322 };
    const aeroport = { latitude: -4.3858, longitude: 15.4446 };
    const km = haversineKm(centre, aeroport);
    expect(km).toBeGreaterThan(12);
    expect(km).toBeLessThan(16);
  });

  it("distingue une courte distance (env. 1,1 km)", () => {
    const a = { latitude: -4.325, longitude: 15.322 };
    const b = { latitude: -4.335, longitude: 15.322 };
    const km = haversineKm(a, b);
    expect(km).toBeGreaterThan(1);
    expect(km).toBeLessThan(1.2);
  });
});

describe("formatDistanceKm", () => {
  it("formate en mètres sous 1 km, en km à une décimale sous 10 km, entier au-delà", () => {
    expect(formatDistanceKm(0.42)).toBe("420 m");
    expect(formatDistanceKm(0.004)).toBe("0 m");
    expect(formatDistanceKm(2.46)).toBe("2,5 km");
    expect(formatDistanceKm(9.99)).toBe("10,0 km");
    expect(formatDistanceKm(12.6)).toBe("13 km");
  });

  it("renvoie une chaîne vide pour une valeur invalide", () => {
    expect(formatDistanceKm(Number.NaN)).toBe("");
    expect(formatDistanceKm(-1)).toBe("");
  });
});

describe("mapsPointUrl", () => {
  it("construit un lien Google Maps à partir des coordonnées", () => {
    expect(mapsPointUrl({ latitude: -4.325, longitude: 15.322 })).toBe(
      "https://www.google.com/maps/search/?api=1&query=-4.325000,15.322000"
    );
  });
});
