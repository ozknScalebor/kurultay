`stats.js` içindeki `average` fonksiyonu, boş dizi kontrolü eklenerek artık boş girdide `NaN` yerine `0` döndürüyor (`xs.length ? sum(xs) / xs.length : 0`).

Doğrulama:
- Değişiklik öncesi `node test.js` çalıştırıldı; mevcut `test.js:6` regresyon testi (`average([]) === 0`) `NaN !== 0` hatasıyla başarısız oldu.
- Değişiklik sonrası `node test.js` başarıyla geçti (`ok`).
- Boş dizi davranışı için test zaten mevcut olduğundan `test.js` üzerinde ek değişiklik yapılmadı.