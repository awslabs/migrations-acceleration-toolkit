## 1.0.0 (2026-11-30)

### Features

* **ci:** add build workflow ([fbeb899](https://github.com/awslabs/migrations-acceleration-toolkit/commit/fbeb89948397af8a16c72f817a1d86fbbf7fb3b9))
* **ci:** add deploy workflow ([0b7a1c3](https://github.com/awslabs/migrations-acceleration-toolkit/commit/0b7a1c3ea5118b63358c1f690f0e7a2d835b398c))
* **ci:** add slack notification ([#2](https://github.com/awslabs/migrations-acceleration-toolkit/issues/2)) ([157ad83](https://github.com/awslabs/migrations-acceleration-toolkit/commit/157ad831c42eb2cb9cc584d0ce7898b2fcf0b445))
* **database:** connect mat to each sql server target vpc on a step of its own ([#19](https://github.com/awslabs/migrations-acceleration-toolkit/issues/19)) ([24b7fbe](https://github.com/awslabs/migrations-acceleration-toolkit/commit/24b7fbe83c9e8b1786768f18260d445dd8b454dc))
* **database:** decide Oracle RAC from feature usage and a new "RAC required" question ([#21](https://github.com/awslabs/migrations-acceleration-toolkit/issues/21)) ([2f0c238](https://github.com/awslabs/migrations-acceleration-toolkit/commit/2f0c238c9de376cb7798fe9c59a66571f5518b4a))
* **database:** delete no backups automatically, and warn before clean up deletes the bucket ([#13](https://github.com/awslabs/migrations-acceleration-toolkit/issues/13)) ([4e2f544](https://github.com/awslabs/migrations-acceleration-toolkit/commit/4e2f544e84746bfe13f0679713fc7e873ebdbe9b))
* **database:** fold guidance sections, flag code to edit, and colour more languages ([#4](https://github.com/awslabs/migrations-acceleration-toolkit/issues/4)) ([325d3ad](https://github.com/awslabs/migrations-acceleration-toolkit/commit/325d3ad74ea7776887159baefd050bf1ec06fb68))
* **database:** prepare RDS for the applications on its own step, and take the final log backups with sessions connected ([#14](https://github.com/awslabs/migrations-acceleration-toolkit/issues/14)) ([ab18edd](https://github.com/awslabs/migrations-acceleration-toolkit/commit/ab18edd2e8040c071fa187c44fc6c8fe703117f4))
* **database:** require migration databases, or none, in the sql server inventory ([#12](https://github.com/awslabs/migrations-acceleration-toolkit/issues/12)) ([eb63dd2](https://github.com/awslabs/migrations-acceleration-toolkit/commit/eb63dd2c3a31d85555a7fc2402b9487e7c354b20))
* **database:** scope the Trustworthy property to SQL Server and surface its sibling flags ([#8](https://github.com/awslabs/migrations-acceleration-toolkit/issues/8)) ([bdb94dd](https://github.com/awslabs/migrations-acceleration-toolkit/commit/bdb94dd747b18f4da1eed5866fba0ab72fb73271))
* initial commit ([ed0d463](https://github.com/awslabs/migrations-acceleration-toolkit/commit/ed0d463d1f72dd676a8d2a0e25d6a6735fe9c446))
* **strands-agent:** group and store chat transcripts separately by subject id ([#23](https://github.com/awslabs/migrations-acceleration-toolkit/issues/23)) ([8cbd0fe](https://github.com/awslabs/migrations-acceleration-toolkit/commit/8cbd0fe84630c7da431f2262f755799dd21561cc))

### Bug Fixes

* **backend:** read each migration's owner once per task list, type-check tests in build ([#18](https://github.com/awslabs/migrations-acceleration-toolkit/issues/18)) ([67b6630](https://github.com/awslabs/migrations-acceleration-toolkit/commit/67b66304c1a77d3863014d3ee67ef791fc188b16))
* **backend:** typecheck task dependency ([7ee4110](https://github.com/awslabs/migrations-acceleration-toolkit/commit/7ee4110615667a99f123dcdc7b7b588f587b70d7))
* **ci:** give e2e API calls a timeout the deployed instance can meet ([#6](https://github.com/awslabs/migrations-acceleration-toolkit/issues/6)) ([13c75f2](https://github.com/awslabs/migrations-acceleration-toolkit/commit/13c75f268a4c9763af8bb400b95f657228b8bc92)), closes [#5](https://github.com/awslabs/migrations-acceleration-toolkit/issues/5)
* **database:** correct the UB1, AF1 and UF4 guidance and the generated RDS stack ([#16](https://github.com/awslabs/migrations-acceleration-toolkit/issues/16)) ([5bece46](https://github.com/awslabs/migrations-acceleration-toolkit/commit/5bece462eef50e99ba696f5038434993fdf2e0e8))
* **database:** delete e2e teardown migrations over the API, not the UI ([#7](https://github.com/awslabs/migrations-acceleration-toolkit/issues/7)) ([7957a62](https://github.com/awslabs/migrations-acceleration-toolkit/commit/7957a6220dbf2673dbbbea717de2ba5fa624851d))
* **database:** generate sql server iac without dms for the native backup and restore, then dms ([#32](https://github.com/awslabs/migrations-acceleration-toolkit/issues/32)) ([94e5f26](https://github.com/awslabs/migrations-acceleration-toolkit/commit/94e5f269285efeec1c3253cd11e3fa850ac7d9c6))
* **database:** name the account on every vpc peering step ([#27](https://github.com/awslabs/migrations-acceleration-toolkit/issues/27)) ([3f250dc](https://github.com/awslabs/migrations-acceleration-toolkit/commit/3f250dc87ef9593192b5cac26849ea015b3ac805))
* **database:** price SQL Server from the InstanceUsage SKU, not UnusedBox ([#5](https://github.com/awslabs/migrations-acceleration-toolkit/issues/5)) ([63d1204](https://github.com/awslabs/migrations-acceleration-toolkit/commit/63d12047d7c27f2c8924f9085771f2a59612ff5c))
* **database:** scope the Hybrid lock counts to the migration schemas ([#17](https://github.com/awslabs/migrations-acceleration-toolkit/issues/17)) ([51ec415](https://github.com/awslabs/migrations-acceleration-toolkit/commit/51ec4154585d7fb6a912042dc5d5c368e075e7c6))
* **e2e:** fix failing e2e tests ([8fe9795](https://github.com/awslabs/migrations-acceleration-toolkit/commit/8fe97959f512d581891950c1a010dd69e4c01d78))
* **frontend:** hide tasks that never ran once a phase has finished ([#26](https://github.com/awslabs/migrations-acceleration-toolkit/issues/26)) ([ab8cd48](https://github.com/awslabs/migrations-acceleration-toolkit/commit/ab8cd48cb31b332748d5d718b3d7636b996fb9cb))
* **frontend:** reduce polling frequency on home page and view migration page ([#15](https://github.com/awslabs/migrations-acceleration-toolkit/issues/15)) ([e318102](https://github.com/awslabs/migrations-acceleration-toolkit/commit/e318102f0a77023c66dcd383928c466e3ac6bd62))
* **orchestrator:** group tasks by migration, cascade tasks deletion on delete migration ([#10](https://github.com/awslabs/migrations-acceleration-toolkit/issues/10)) ([32d9ced](https://github.com/awslabs/migrations-acceleration-toolkit/commit/32d9ced7a245423f89e4967f88fe14dfb2b68176))
* **orchestrator:** stop saving bpmn logs on disk ([#9](https://github.com/awslabs/migrations-acceleration-toolkit/issues/9)) ([267f6ab](https://github.com/awslabs/migrations-acceleration-toolkit/commit/267f6abf275f800ebefa1e726a0b0ea400bc7659))
* **platform:** stop concurrent SQLite writers corrupting the databases on EFS ([#22](https://github.com/awslabs/migrations-acceleration-toolkit/issues/22)) ([e34e93a](https://github.com/awslabs/migrations-acceleration-toolkit/commit/e34e93a1d1ac660bfd13afb104dd914e1b3c07f4))
* reduce user data size ([#36](https://github.com/awslabs/migrations-acceleration-toolkit/issues/36)) ([5103ff0](https://github.com/awslabs/migrations-acceleration-toolkit/commit/5103ff0ecd7364f6fe6fbd58ebc6c2e0b4c7f987))

### Documentation

* added Oracle data migration tasks ([#24](https://github.com/awslabs/migrations-acceleration-toolkit/issues/24)) ([ddc05cc](https://github.com/awslabs/migrations-acceleration-toolkit/commit/ddc05cc74fbf26448da7987f2afdfbcc401c29bc))
* added README ([#37](https://github.com/awslabs/migrations-acceleration-toolkit/issues/37)) ([9a8a66b](https://github.com/awslabs/migrations-acceleration-toolkit/commit/9a8a66b6e52ee36b6adf3c9705c8ca8b046f1b0a))
* added sql data migration steps ([#33](https://github.com/awslabs/migrations-acceleration-toolkit/issues/33)) ([d7b26e5](https://github.com/awslabs/migrations-acceleration-toolkit/commit/d7b26e559df8e67ce3e7253fc9b8b7b03fb28d61))
* fix build issues ([#35](https://github.com/awslabs/migrations-acceleration-toolkit/issues/35)) ([fbab568](https://github.com/awslabs/migrations-acceleration-toolkit/commit/fbab568477542771c07a29880fb3ffda13080639))
* fix missing images ([#34](https://github.com/awslabs/migrations-acceleration-toolkit/issues/34)) ([b5fe59f](https://github.com/awslabs/migrations-acceleration-toolkit/commit/b5fe59fb6fe2a2a67cc296ec1ddf86a3726d7cf5))
* tech content for release ([#38](https://github.com/awslabs/migrations-acceleration-toolkit/issues/38)) ([c49e8d9](https://github.com/awslabs/migrations-acceleration-toolkit/commit/c49e8d946c249f83cca900e2b35038ac1998a765))
* updates to admin and access content ([#11](https://github.com/awslabs/migrations-acceleration-toolkit/issues/11)) ([f18677e](https://github.com/awslabs/migrations-acceleration-toolkit/commit/f18677e4a6886b31c5f930d61a7ab05211673fa2))
* Updates to migration details and docs pages ([#3](https://github.com/awslabs/migrations-acceleration-toolkit/issues/3)) ([5c6669c](https://github.com/awslabs/migrations-acceleration-toolkit/commit/5c6669cc4175a52567e7a46a05d05dea76f51aee))
