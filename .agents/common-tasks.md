# Common Tasks for AI Agents

Linked from `AGENTS.md`. Step-by-step playbooks for recurring changes to this SDK.

### Adding a New Authentication Method

1. Check if it exists in OpenAPI types (`src/models/openapi-ts/`)
2. Add method-specific types to `src/models/index.ts`
3. Update `RbaClient` or `AuthClient` with the new method logic
4. Add a manual test page in `test/test-manual/[method-name]/`
5. Update README/guides with usage examples

### Adding a New Utility Function

1. Add it to the appropriate `src/utils/` file (or a new one, categorized like the existing files)
2. Add unit tests in `test/unit/`
3. Only export from `src/index.ts` if it's meant to be public

### Modifying Token Storage

1. Update `Store`/`StorageManager` in `src/storage/StorageManager.ts` (memory and localStorage implementations both live in this one file)
2. Add tests in `test/unit/storage/`
3. Consider a migration path for existing stored data

### Adding API Endpoints

1. Update the OpenAPI spec (`bun run api:download`) and regenerate types (`bun run api:generate`)
2. Add an API client function to `src/api.ts`
3. Update client classes to use the new endpoint, add tests

### Rotating `GH_COM_PAT`

Credential for the GHE → github.com mirror. Used by `sync-to-github.yml` (push `main`/tags) and `release-please.yml` (push release tag, `gh release create`). Stored as a GHE repo secret; the token is the fine-grained PAT "GHE Mirror Sync — idaas-auth-js" on github.com.

1. Create or regenerate the token as a user with the **Admin** role on `EntrustCorporation/idaas-auth-js`; the mirror's `main` ruleset is bypassed only by Admin
2. Fine-grained PAT limited to that repo, with **Contents: Read and write** and **Workflows: Read and write** (classic PAT: `repo` + `workflow` scopes, SSO-authorized)
3. Set an expiry; an expired token fails both workflows
4. Update the `GH_COM_PAT` secret, re-run the latest "Sync to GitHub.com" run for `main`, and confirm github.com `main` matches GHE `main`; "Last used" on the token's github.com page should update

Without Workflows write, syncs keep passing until a push touches `.github/workflows/**`, then fail with `GH013 ... without workflow scope`. If that happens with correct token permissions, the secret holds a different token than the one you checked.
