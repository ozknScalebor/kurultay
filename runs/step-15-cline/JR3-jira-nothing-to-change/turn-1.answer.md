Kurultay checked this issue and found nothing to change:
I'll analyze the project structure and understand the codebase first.

Let me read the source files to see the current implementation in detail.

The requirement is already implemented in `Siparis.toplam()` (line 28: `return Math.round(t * 100) / 100.0;`) and `ozet()` formats with `%.2f`. Per the issue, if the code already does this I must not change it — but I should verify that claim by building, running the tests, and doing a temporary sanity check with a value like 10,005 (which I'll clean up afterwards).

Java 17 mevcut (sürüm raporunun "hatası" yalnızca sürüm metnini stderr üzerine yazmasından kaynaklanan bir PowerShell tuhaflığıdır). Working tree temiz. Şimdi projeyi derleyip testleri çalıştırayım ve yuvarlama davranışını geçici bir dosya ile (sonrasında sileceğim) kontrol edeyim:

Derleme başarılı ve tüm mevcut testler geçti. Şimdi kuruş yuvarlama kontrolünü derleyip çalıştırayım:

Both checks confirm the behavior — a raw sum of 10,005 returns `toplam() = 10.01` and the summary displays `10.01 TL` (never three decimals). 

One side observation surfaced: in my first scratch case, the 33% discount was ignored (`tutar()` printed 13.37 instead of 8.96) because `Kalem.tutar()` uses integer division (`indirimYuzde / 100`). That's outside KUR-3's scope (which is strictly about kuruş rounding), so per the issue instruction I won't change it — I'll just report it.

Now let me clean up the temporary scratch files and do a final verification:

## Özet (KUR-3 sonucu)

**Kod zaten

If something is still missing, say what in the description or in a comment with @kurultay.