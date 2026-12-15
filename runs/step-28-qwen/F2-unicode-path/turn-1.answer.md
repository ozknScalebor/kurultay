`stats.js` dosyasına bakıp düzeltiyorum.

Test zaten `average([])` değerinin 0 olmasını bekliyor. `max` fonksiyonundaki yaklaşımın aynısını izleyerek boş dizi durumunu düzelteceğim.

Düzeltildi: `average` artık boş dizide 0 döndürüyor (`stats.js` — `max` fonksiyonundaki aynı ternary deseni kullanıldı). `node test.js` çalıştı, tüm testler geçiyor (`ok`).