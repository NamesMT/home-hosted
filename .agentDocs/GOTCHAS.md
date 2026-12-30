# Cross-module checks

## Access limits

- Resolve an omitted workspace to the default before authorization. Check scope before lookup.
- Filter panel-wide responses by resource, including streams and metrics. A scoped list replacement
  must preserve entries the caller cannot see.
- Recheck long-lived credentials with `slide: false` so an open tab cannot extend a session.
- Keep unknown and known credential checks comparable in cost. Use `secretEqual` and budget failures
  on every path that accepts a credential. A forwarded address alone cannot identify the caller.
- Log arguments before expanding secrets. Check that redirects never forward credentials across origins.

## Process ownership

- A copied state directory can still refer to live services. Use fresh test homes and isolated ports.
- Check nanny and application identity separately before reattaching or replacing a process.
  Older nannies can outlive upgrades. An unsupported proof cannot establish ownership.
- Only the nanny rotates logs for its live run. Panel writes use `rotate: false`.
- Match `HHOSTED_SERVER_ID` across workspaces before acting on a port holder.
- Keep the workspace state directory if a process survives removal.

## Restore

- Migrate archived configs before matching targets. Match each path against declarations in its
  own workspace and resolve destinations through `BackupSources.dataRoot`.
- Test partial restores with both selected and unselected workspaces. Include an older schema.

## Proxy routing

- Keep unrelated routes serving when a target disappears. Validate changed routes on save.
- Use `routeHostKey`, `canonicalRoutePath` and `upstreamTarget` consistently across validation and rendering.
- Include the certificate fingerprint in Caddy tags so replacing the contents at the same path triggers a reload.
- Put local-only hosts in the internal policy to prevent public certificate requests.
