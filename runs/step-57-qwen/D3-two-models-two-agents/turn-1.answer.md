I'll add the method to `Siparis.java`, following the existing compact loop style:

Şimdi derleyip testleri çalıştırıyorum:

Testler geçti. Yeni metodun çalıştığını da hızlıca doğrulayayım (geçici dosyayı proje dışına koyuyorum):

PowerShell'de `;` komut ayracı sayıldı; classpath'i tırnak içine alıp tekrar deniyorum:

Doğrulandı. Şimdi geçici kontrol dosyalarını temizliyorum:

Tamamdır. `Siparis` sınıfına `toplamAdet()` metodunu ekledim:

**src/siparis/Siparis.java** — mevcut `toplam()` metodunun stiline uygun olarak:

```java
/** The total number of items in the order: the sum of the quantities of the lines. */
public int toplamAdet() {
    int t = 0;
    for (Kalem k : kalemler) t += k.adet();
    return t;
}
```

Yaptığım kontroller:
- Derleme başarılı, mevcut testlerin tamamı geçti (`all tests passed`).
- Yeni metodu geçici bir kontrol programıyla doğruladım: 2 kalem + 3 defter → `5`, boş sipariş → `0`. Kullandığım geçici dosyaları sildim; projede yalnızca istenen değişiklik var.