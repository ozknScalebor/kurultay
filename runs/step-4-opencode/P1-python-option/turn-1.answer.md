Şimdi proje yapılandırmasını ve mevcut kongeleri kontrol edeyim:

Doctests are run in CI (`--doctest-modules`), so docstring examples must be exact. Now I'll make the changes:

Şimdi testleri ekleyeyim:

Şimdi testleri ve lint'i çalıştırın:

Bağımlılıkları kurmak için ağ erişimi yok. Modülü doğrudan manuel doğrulama ile doğrulayacağım (pytest'i taklit eden doctestler dahil):

One expectation in my test was wrong — `999500` with `%.0f` rounds up and carries to the next unit (consistent with the existing long-form test expecting "1 million"), so short form is "1M". Fixing the test:

README usage examples are user-facing; I'll add one short-mode line there for discoverability:

Lint araçları mevcut değil (ağ erişimi yok), bu yüzden son kodu elle gözden geçireceğim: