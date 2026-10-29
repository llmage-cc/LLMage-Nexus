# XDHS fork patches

`Mage.Proxy` is compiled from source against XMage fork artifacts. The nexus
fork (`../xmage-fork`, branch `nexus`) carries a few small patches that the
proxy source depends on. When building a second proxy flavor against the
xenohedron fork (XDHS server, tag `1.6.1-XDHS-r2`), those same patches must be
applied to that checkout before `mvn install`.

The files touched by these patches are byte-identical between the tag they
were generated from and `1.6.1-XDHS-r2`, so `git apply`
against the XDHS checkout is clean. (The nexus branch itself moved to
`xmage_1.4.62V1`, where upstream carries its own thread-pool fix; `1.6.1-XDHS-r2`
carries the same fix, which is why patch 0003 is retired and not applied.)

| Patch | Source commit (fork `nexus`) | Why the proxy needs it |
| --- | --- | --- |
| `0001-matchoptions-test-mode.patch` | `40a0cda712` | `MatchOptions.setSkipInitShuffling` / `setSkipStartingPlayerChoice` (deterministic test mode). Explicit `serialVersionUID` keeps the extra fields wire-compatible with unmodified servers. |
| `0002-cheatsetup-client.patch` | `0e95f17bb9` | `SessionImpl.cheatSetup` + `MageServer`/`Testable` declarations. Against a stock XDHS server the call fails softly (the server has no such remote method). |
| `0003-custom-threadpool-shared-pool.patch` (now under `retired/`) | `f1179a096d` | jboss-remoting instantiates `CustomThreadPool` per connection and never releases it; the shared pool bounds the leak that degrades long-lived multi-tenant proxies. Retired from `1.6.1-XDHS-r2` on: the XDHS fork carries the upstream fix itself (`CustomThreadPool.enableIdleThreadExit`, idle threads stop after 60 s), so the patch no longer applies and must not be applied. The file lives in `retired/` so the glob `patches/xdhs/*.patch` (and `scripts/deploy/host-xdhs.sh`) only ever applies active patches. |

## How to build the XDHS flavor

```bash
git clone https://github.com/xenohedron/mage ../xmage-xdhs
git -C ../xmage-xdhs checkout 1.6.1-XDHS-r2
for p in patches/xdhs/0001-*.patch patches/xdhs/0002-*.patch; do git -C ../xmage-xdhs apply "$p"; done
mvn -q -f ../xmage-xdhs/pom.xml -pl Mage.Common,Mage,Mage.Sets,Mage.Server.Plugins/Mage.Deck.Constructed -am install -DskipTests

# Build the proxy in a throwaway copy: `clean` must not delete the nexus jar
# that lives in Mage.Proxy/target (host service and local assemble use it).
rm -rf /tmp/mage-proxy-xdhs && mkdir -p /tmp/mage-proxy-xdhs
cp Mage.Proxy/pom.xml /tmp/mage-proxy-xdhs/ && cp -R Mage.Proxy/src /tmp/mage-proxy-xdhs/src
mvn -q -f /tmp/mage-proxy-xdhs/pom.xml -Dmage.version=1.6.1 clean package -DskipTests
cp /tmp/mage-proxy-xdhs/target/mage-proxy-1.6.1.jar Mage.Proxy/target/
# -> Mage.Proxy/target/mage-proxy-1.6.1.jar (coexists with mage-proxy-1.4.62.jar)
```

The proxy needs `org.mage:mage-deck-constructed` (deck validation), which is why
the install list includes `Mage.Server.Plugins/Mage.Deck.Constructed`.

CI does the same in `.github/workflows/modules.yml` (`proxy-xdhs` job; fresh
checkout, so it can clean in place). `node scripts/build.mjs proxy` (nexus)
runs `clean` and removes the XDHS jar from `Mage.Proxy/target`; rerun the copy
build above to restore it for local launcher staging (`assemble-modules.mjs`).

## Regenerating a patch

From the nexus fork checkout:

```bash
git -C ../xmage-fork diff <commit>^ <commit> -- <paths> > patches/xdhs/<name>.patch
```

Keep each patch scoped to what the proxy build needs (client-side classes).
Server-side halves (e.g. `Mage.Server` implementations) are not needed to
compile the proxy.
