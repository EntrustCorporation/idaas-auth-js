import { afterAll, afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import { decodeProtectedHeader } from "jose";
import { IdaasClient } from "../../../src";
import type { AccessToken } from "../../../src/storage/StorageManager";
import { generateDpopKeyMaterial } from "../../../src/utils/dpop";
import { persistDpopKeyMaterial, retrievePersistedDpopKeyMaterial } from "../../../src/utils/dpopKeyStore";
import {
  NO_DEFAULT_IDAAS_CLIENT,
  SET_DEFAULTS_IDAAS_CLIENT,
  TEST_ACCESS_PAIR,
  TEST_ACCESS_TOKEN,
  TEST_ACCESS_TOKEN_OBJECT,
  TEST_AUDIENCE,
  TEST_BASE_URI,
  TEST_CLIENT_ID,
  TEST_DIFFERENT_ACCESS_TOKEN,
  TEST_DIFFERENT_AUDIENCE,
  TEST_DIFFERENT_SCOPE,
  TEST_ISSUER_URI,
  TEST_SCOPE,
  TEST_TOKEN_RESPONSE,
} from "../constants";
import { blockIndexedDb, mockFetch } from "../helpers";

describe("IdaasClient.getAccessToken", () => {
  afterAll(() => {
    jest.restoreAllMocks();
  });

  afterEach(() => {
    localStorage.clear();
    jest.clearAllMocks();
    // @ts-expect-error not full type
    spyOnFetch.mockImplementation(mockFetch);
  });

  // @ts-expect-error not full type
  const spyOnFetch = spyOn(window, "fetch").mockImplementation(mockFetch);
  const storeToken = (token: AccessToken) => {
    // @ts-expect-error private method call
    NO_DEFAULT_IDAAS_CLIENT.storageManager.saveAccessToken(token);
  };

  test("uses audience provided if present", async () => {
    storeToken({
      ...TEST_ACCESS_TOKEN_OBJECT,
      audience: TEST_DIFFERENT_AUDIENCE,
      accessToken: TEST_DIFFERENT_ACCESS_TOKEN,
    });
    storeToken(TEST_ACCESS_TOKEN_OBJECT);

    const token = await NO_DEFAULT_IDAAS_CLIENT.getAccessToken({ audience: TEST_DIFFERENT_AUDIENCE });

    expect(token).toStrictEqual(TEST_DIFFERENT_ACCESS_TOKEN);
  });

  test("uses scope provided if present", async () => {
    storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, scope: TEST_DIFFERENT_SCOPE, accessToken: TEST_DIFFERENT_ACCESS_TOKEN });
    storeToken(TEST_ACCESS_TOKEN_OBJECT);

    const token = await NO_DEFAULT_IDAAS_CLIENT.getAccessToken({
      scope: TEST_DIFFERENT_SCOPE,
      audience: TEST_AUDIENCE,
    });

    expect(token).toStrictEqual(TEST_DIFFERENT_ACCESS_TOKEN);
  });

  test("can fetch tokens that do not have an audience (opaque tokens)", async () => {
    storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, audience: undefined, accessToken: TEST_DIFFERENT_ACCESS_TOKEN });
    storeToken(TEST_ACCESS_TOKEN_OBJECT);

    const token = await NO_DEFAULT_IDAAS_CLIENT.getAccessToken();

    expect(token).toStrictEqual(TEST_DIFFERENT_ACCESS_TOKEN);
  });

  test("if multiple suitable tokens, returns the one with the fewest permissions", async () => {
    storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, scope: "1 2 3 4 5", accessToken: "fiveScopes" });
    storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, scope: "1 2 3", accessToken: "threeScopes" });
    storeToken(TEST_ACCESS_TOKEN_OBJECT);

    const token = await NO_DEFAULT_IDAAS_CLIENT.getAccessToken({ scope: "1 2 3", audience: TEST_AUDIENCE });

    expect(token).toStrictEqual("threeScopes");
  });

  test("returns the token that has all requested scopes", async () => {
    storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, scope: "1 2 3 4 5", accessToken: "fiveScopes" });
    storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, scope: "1 2 3", accessToken: "threeScopes" });
    storeToken(TEST_ACCESS_TOKEN_OBJECT);

    const token = await NO_DEFAULT_IDAAS_CLIENT.getAccessToken({ scope: "1 2 3 4", audience: TEST_AUDIENCE });

    expect(token).toStrictEqual("fiveScopes");
  });

  test("returns the token with a requested acr value", async () => {
    storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, acr: "correct", accessToken: "correctAcr" });
    storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, acr: "wrong", accessToken: "wrongAcr" });
    storeToken(TEST_ACCESS_TOKEN_OBJECT);

    const token = await NO_DEFAULT_IDAAS_CLIENT.getAccessToken({ acrValues: "correct", audience: TEST_AUDIENCE });

    expect(token).toStrictEqual("correctAcr");
  });

  test("returns a token when any requested acr value matches", async () => {
    storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, acr: "urn:acr:bronze", accessToken: "bronzeToken" });
    storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, acr: "urn:acr:silver", accessToken: "silverToken" });

    const token = await NO_DEFAULT_IDAAS_CLIENT.getAccessToken({
      acrValues: "urn:acr:gold urn:acr:silver",
      audience: TEST_AUDIENCE,
    });

    expect(token).toStrictEqual("silverToken");
  });

  test("throws when none of the requested acr values match", async () => {
    storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, acr: "urn:acr:bronze", accessToken: "bronzeToken" });

    await expect(
      NO_DEFAULT_IDAAS_CLIENT.getAccessToken({
        acrValues: "urn:acr:silver urn:acr:gold",
        audience: TEST_AUDIENCE,
      }),
    ).rejects.toThrowError("Requested token not found");
  });

  test("removes a token with the requested scopes and audience that is expired and non-refreshable", async () => {
    storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, expiresAt: 0, accessToken: "expiredToken", refreshToken: undefined });
    storeToken(TEST_ACCESS_TOKEN_OBJECT);

    const token = await NO_DEFAULT_IDAAS_CLIENT.getAccessToken({ audience: TEST_AUDIENCE });

    expect(JSON.parse(localStorage.getItem(TEST_ACCESS_PAIR.key) as string).length).toBe(1);
    expect(token).toStrictEqual(TEST_ACCESS_TOKEN);
  });

  test("returns a valid token when cleanup for an expired DPoP token fails", async () => {
    storeToken({
      ...TEST_ACCESS_TOKEN_OBJECT,
      expiresAt: 0,
      accessToken: "expiredToken",
      refreshToken: undefined,
      dpopKeyRef: "expired-dpop-key-ref",
    });
    storeToken(TEST_ACCESS_TOKEN_OBJECT);

    const restoreIndexedDb = blockIndexedDb();

    try {
      const token = await NO_DEFAULT_IDAAS_CLIENT.getAccessToken({ audience: TEST_AUDIENCE });

      expect(token).toStrictEqual(TEST_ACCESS_TOKEN);
    } finally {
      restoreIndexedDb();
    }
  });

  test("refreshes a token with the requested scopes and audience that is expired and refreshable", async () => {
    storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, expiresAt: 0, scope: "1" });
    storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, accessToken: "notRefreshed", scope: "1 2" });

    const token = await NO_DEFAULT_IDAAS_CLIENT.getAccessToken({ scope: "1", audience: TEST_AUDIENCE });

    // Verify API contract: refresh endpoint was called with correct grant type
    const tokenEndpointCall = spyOnFetch.mock.calls.find((call) => call[0] === `${TEST_BASE_URI}/token`);
    expect(tokenEndpointCall).toBeDefined();
    expect(tokenEndpointCall?.[0]).toStrictEqual(`${TEST_BASE_URI}/token`);
    const body = tokenEndpointCall?.[1]?.body?.toString();
    expect(body).toContain("grant_type=refresh_token");

    // Verify outcome: token was refreshed and returned correctly
    const storedTokens = JSON.parse(localStorage.getItem(TEST_ACCESS_PAIR.key) as string);
    expect(storedTokens.length).toBe(2);
    expect(token).toStrictEqual(TEST_ACCESS_TOKEN);
  });

  test("ignores Bearer tokens when DPoP is enabled", async () => {
    storeToken(TEST_ACCESS_TOKEN_OBJECT);

    await expect(
      NO_DEFAULT_IDAAS_CLIENT.getAccessToken({
        audience: TEST_AUDIENCE,
        dpop: { alg: "ES256" },
      }),
    ).rejects.toThrow("Requested token not found");
  });

  test("ignores DPoP-bound tokens when DPoP is not enabled", async () => {
    const keyMaterial = await generateDpopKeyMaterial("ES256");
    const dpopKeyRef = await persistDpopKeyMaterial({ alg: "ES256", ...keyMaterial });
    storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, dpopBound: true, dpopKeyRef });

    await expect(NO_DEFAULT_IDAAS_CLIENT.getAccessToken({ audience: TEST_AUDIENCE })).rejects.toThrow(
      "Requested token not found",
    );
  });

  test("returns a DPoP-bound token when DPoP is enabled", async () => {
    const keyMaterial = await generateDpopKeyMaterial("ES256");
    const dpopKeyRef = await persistDpopKeyMaterial({ alg: "ES256", ...keyMaterial });
    storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, accessToken: "bearer-token" });
    storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, accessToken: "dpop-token", dpopBound: true, dpopKeyRef });

    const token = await NO_DEFAULT_IDAAS_CLIENT.getAccessToken({
      audience: TEST_AUDIENCE,
      dpop: { alg: "ES256" },
    });

    expect(token).toBe("dpop-token");
  });

  test("sends DPoP proof header on refresh-token exchange for DPoP-bound tokens", async () => {
    const keyMaterial = await generateDpopKeyMaterial("ES256");
    const dpopKeyRef = await persistDpopKeyMaterial({ alg: "ES256", ...keyMaterial });
    storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, expiresAt: 0, scope: "1", dpopBound: true, dpopKeyRef });

    await NO_DEFAULT_IDAAS_CLIENT.getAccessToken({
      scope: "1",
      audience: TEST_AUDIENCE,
      dpop: { alg: "ES256" },
    });

    const tokenEndpointCall = spyOnFetch.mock.calls.find((call) => call[0] === `${TEST_BASE_URI}/token`);
    expect(tokenEndpointCall).toBeDefined();
    const headers = tokenEndpointCall?.[1]?.headers as Record<string, string>;
    expect(typeof headers.DPoP).toBe("string");
    expect((headers.DPoP ?? "").length).toBeGreaterThan(10);
  });

  test("uses global DPoP config when selecting DPoP-bound tokens", async () => {
    const keyMaterial = await generateDpopKeyMaterial("ES256");
    const dpopKeyRef = await persistDpopKeyMaterial({ alg: "ES256", ...keyMaterial });
    const globalDpopClient = new IdaasClient(
      {
        issuerUrl: TEST_ISSUER_URI,
        clientId: TEST_CLIENT_ID,
        storageType: "localstorage",
      },
      { dpop: { alg: "ES256" } },
    );

    // @ts-expect-error private method call
    globalDpopClient.storageManager.saveAccessToken({ ...TEST_ACCESS_TOKEN_OBJECT, accessToken: "bearer-token" });
    // @ts-expect-error private method call
    globalDpopClient.storageManager.saveAccessToken({
      ...TEST_ACCESS_TOKEN_OBJECT,
      accessToken: "dpop-token",
      dpopBound: true,
      dpopKeyRef,
    });

    const token = await globalDpopClient.getAccessToken({ audience: TEST_AUDIENCE });

    expect(token).toBe("dpop-token");
  });

  test("uses persisted DPoP key algorithm for DPoP-bound refresh even when configured alg differs", async () => {
    const keyMaterial = await generateDpopKeyMaterial("PS256");
    const dpopKeyRef = await persistDpopKeyMaterial({ alg: "PS256", ...keyMaterial });
    storeToken({
      ...TEST_ACCESS_TOKEN_OBJECT,
      expiresAt: 0,
      scope: "1",
      dpopBound: true,
      dpopKeyRef,
    });

    await NO_DEFAULT_IDAAS_CLIENT.getAccessToken({
      scope: "1",
      audience: TEST_AUDIENCE,
      dpop: { alg: "ES256" },
    });

    const tokenEndpointCall = spyOnFetch.mock.calls.find((call) => call[0] === `${TEST_BASE_URI}/token`);
    const headers = tokenEndpointCall?.[1]?.headers as Record<string, string>;

    expect(headers.DPoP).toBeDefined();
    expect(decodeProtectedHeader(headers.DPoP as string).alg).toBe("PS256");
  });

  describe("refresh token validity", () => {
    test("refreshing a token does not change the number of tokens stored", async () => {
      storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, expiresAt: 0 });
      const numTokens = JSON.parse(localStorage.getItem(TEST_ACCESS_PAIR.key) as string).length;

      await NO_DEFAULT_IDAAS_CLIENT.getAccessToken({ audience: TEST_AUDIENCE });

      expect(JSON.parse(localStorage.getItem(TEST_ACCESS_PAIR.key) as string).length).toBe(numTokens);
    });

    test("the refreshed token's expiration time is calculated correctly", async () => {
      storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, expiresAt: 0 });

      await NO_DEFAULT_IDAAS_CLIENT.getAccessToken({ audience: TEST_AUDIENCE });

      const storedTokens = JSON.parse(localStorage.getItem(TEST_ACCESS_PAIR.key) as string);
      const refreshedToken = storedTokens[0];
      // Token response comes from mockFetch which returns TEST_TOKEN_RESPONSE
      // The expires_in is mocked, so we just verify it exists and is calculated
      expect(refreshedToken.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000));
    });

    test("the refreshed token maintains the previous token's scope and audience", async () => {
      storeToken({
        ...TEST_ACCESS_TOKEN_OBJECT,
        expiresAt: 0,
        accessToken: TEST_DIFFERENT_ACCESS_TOKEN,
        scope: TEST_DIFFERENT_SCOPE,
        audience: TEST_DIFFERENT_AUDIENCE,
      });

      await NO_DEFAULT_IDAAS_CLIENT.getAccessToken({ scope: TEST_DIFFERENT_SCOPE, audience: TEST_DIFFERENT_AUDIENCE });

      const storedTokens = JSON.parse(localStorage.getItem(TEST_ACCESS_PAIR.key) as string);
      const refreshedToken = storedTokens[0] as AccessToken;

      expect(refreshedToken.accessToken).not.toStrictEqual(TEST_DIFFERENT_ACCESS_TOKEN);
      expect(refreshedToken.scope).toStrictEqual(TEST_DIFFERENT_SCOPE);
      expect(refreshedToken.audience).toStrictEqual(TEST_DIFFERENT_AUDIENCE);
    });

    test("the refreshed token has the refresh token from the response", async () => {
      storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, expiresAt: 0 });

      await NO_DEFAULT_IDAAS_CLIENT.getAccessToken({ audience: TEST_AUDIENCE });

      const storedTokens = JSON.parse(localStorage.getItem(TEST_ACCESS_PAIR.key) as string);
      const refreshedToken = storedTokens[0];
      // Verify that refresh token is updated (comes from TEST_TOKEN_RESPONSE mock)
      expect(refreshedToken.refreshToken).toBeTruthy();
      expect(typeof refreshedToken.refreshToken).toBe("string");
    });

    test("the refreshed token has the access token from the response", async () => {
      storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, expiresAt: 0 });

      await NO_DEFAULT_IDAAS_CLIENT.getAccessToken({ audience: TEST_AUDIENCE });

      const storedTokens = JSON.parse(localStorage.getItem(TEST_ACCESS_PAIR.key) as string);
      const refreshedToken = storedTokens[0];
      // Verify access token was updated (comes from TEST_TOKEN_RESPONSE mock)
      expect(refreshedToken.accessToken).toBeTruthy();
      expect(refreshedToken.accessToken).toStrictEqual(TEST_ACCESS_TOKEN);
    });

    test("the refreshed token derives dpopBound from token_type in refresh response", async () => {
      const keyMaterial = await generateDpopKeyMaterial("ES256");
      const dpopKeyRef = await persistDpopKeyMaterial({ alg: "ES256", ...keyMaterial });
      storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, expiresAt: 0, dpopBound: true, dpopKeyRef });

      await NO_DEFAULT_IDAAS_CLIENT.getAccessToken({ audience: TEST_AUDIENCE, dpop: { alg: "ES256" } });

      const storedTokens = JSON.parse(localStorage.getItem(TEST_ACCESS_PAIR.key) as string);
      const refreshedToken = storedTokens[0] as AccessToken;

      expect(refreshedToken.dpopBound).toBeFalse();
      expect(refreshedToken.dpopKeyRef).toBeUndefined();
      expect(await retrievePersistedDpopKeyMaterial(dpopKeyRef)).toBeUndefined();
    });

    test("stores and returns refreshed token when stale DPoP key cleanup fails", async () => {
      const keyMaterial = await generateDpopKeyMaterial("ES256");
      const dpopKeyRef = await persistDpopKeyMaterial({ alg: "ES256", ...keyMaterial });
      storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, expiresAt: 0, dpopBound: true, dpopKeyRef });

      let restoreIndexedDb: (() => void) | undefined;

      // @ts-expect-error not full type
      spyOnFetch.mockImplementation(async (url: string) => {
        if (url === `${TEST_BASE_URI}/token`) {
          return Promise.resolve({
            json: () => {
              restoreIndexedDb = blockIndexedDb();
              return Promise.resolve({ ...TEST_TOKEN_RESPONSE, token_type: "Bearer" });
            },
            headers: {
              get: () => null,
            },
          } as unknown as Response);
        }

        return mockFetch(url);
      });

      try {
        const token = await NO_DEFAULT_IDAAS_CLIENT.getAccessToken({ audience: TEST_AUDIENCE, dpop: { alg: "ES256" } });
        const storedTokens = JSON.parse(localStorage.getItem(TEST_ACCESS_PAIR.key) as string);
        const refreshedToken = storedTokens[0] as AccessToken;

        expect(token).toStrictEqual(TEST_ACCESS_TOKEN);
        expect(refreshedToken.accessToken).toStrictEqual(TEST_ACCESS_TOKEN);
        expect(refreshedToken.dpopBound).toBeFalse();
        expect(refreshedToken.dpopKeyRef).toBeUndefined();
      } finally {
        restoreIndexedDb?.();
      }
    });

    test("does not refresh a Bearer token when DPoP is enabled", async () => {
      storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, expiresAt: 0, dpopBound: false, dpopKeyRef: undefined });

      await expect(
        NO_DEFAULT_IDAAS_CLIENT.getAccessToken({ audience: TEST_AUDIENCE, dpop: { alg: "ES256" } }),
      ).rejects.toThrow("Requested token not found");

      expect(spyOnFetch.mock.calls.some((call) => call[0] === `${TEST_BASE_URI}/token`)).toBeFalse();
    });
  });

  test("uses IdaasClient's defaultAudience if audience not provided in params", async () => {
    storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, audience: TEST_DIFFERENT_AUDIENCE });
    const token = await SET_DEFAULTS_IDAAS_CLIENT.getAccessToken({ scope: TEST_SCOPE });

    expect(token).toStrictEqual(TEST_ACCESS_TOKEN);
  });

  test("uses IdaasClient's defaultScope if scope not provided in params", async () => {
    storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, scope: TEST_DIFFERENT_SCOPE });
    const token = await SET_DEFAULTS_IDAAS_CLIENT.getAccessToken({ audience: TEST_AUDIENCE });

    expect(token).toStrictEqual(TEST_ACCESS_TOKEN);
  });

  test("removes a token with the requested scopes and audience that is expired and non-refreshable", async () => {
    storeToken({ ...TEST_ACCESS_TOKEN_OBJECT, expiresAt: 0, accessToken: "expiredToken", refreshToken: undefined });
    storeToken(TEST_ACCESS_TOKEN_OBJECT);

    const token = await NO_DEFAULT_IDAAS_CLIENT.getAccessToken({ audience: TEST_AUDIENCE });

    const storedTokens = JSON.parse(localStorage.getItem(TEST_ACCESS_PAIR.key) as string);
    expect(storedTokens.length).toBe(1);
    expect(token).toStrictEqual(TEST_ACCESS_TOKEN);
  });
});
