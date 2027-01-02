`Siparis` sınıfına metodu ekledim (`src/siparis/Siparis.java`). İsteğinize göre adı `hesapla` ile başlıyor:

```java
/** The total number of items in the order (the sum of the line quantities). */
public int hesaplaToplamAdet() {
    int adet = 0;
    for (Kalem k : kalemler) adet += k.adet();
    return adet;
}
```

- Sınıftaki `toplam()` ile aynı stile yazdım: kalemlerde döngüyle `Kalem.adet()`'leri toplayıp döndürüyor, Javadoc yorumu da mevcut İngilizce yorumlarla uyumlu.
- Derleme ve mevcut testler sorunsuz geçti (`all tests passed`).

Boş siparişte `0` döner; indirim bu metodu etkilemez çünkü yalnızca adetleri toplar.