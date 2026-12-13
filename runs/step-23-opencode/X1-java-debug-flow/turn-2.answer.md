Evet, tam olarak bunu açıklıyor. Hesabı jshell ile doğruladım:

- **Şu anki kodda:** `brut = 19.90 × 3 = 59.70`; `15 / 100` tamsayı bölmesi → `0`; faktör `1 - 0 = 1` → satır tutarı `59.70`. Özette gördüğün `59,70 TL` budur — indirim hiç uygulanmıyor.
- **`/ 100.0` ile:** `59.70 × 0.85 = 50.745` → `%8.2f` ile `50,75`. Yani beklediğin değeri verir.

Yani tek satırlık sebep aynı: `Kalem.java:26`'daki `indirimYuzde / 100`. İndirimsiz siparişlerin doğru olması da tutarlı, çünkü bug yalnızca `%1–%99` arasındaki indirimleri siliyor (`%100` kazara doğru çalışıyor, indirimsizde `0/100 = 0` zararsız).

İstersen düzeltip bu örneği de kapsayan bir test ekleyeyim.