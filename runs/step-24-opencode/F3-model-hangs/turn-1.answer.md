Test önceden başarısızdı: `average([])` testi 0 bekliyor ama kod `NaN` döndürüyor. Projenin kendi test beklentisine uygun olacak şekilde düzeltiyorum.

`median` eklendi (stats.js:15) ve test.js'e tek/çift sayılı dizi ile boş dizi testleri yazıldı. Ayrıca `average([])` testi geçmiyordu (`NaN`), kod testin beklediği `0` değerini döndürecek şekilde düzeltildi. `node test.js` → `ok`.