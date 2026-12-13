package fatura;

/**
 * Fatura tutarlarý ve KDV hesabý. Tutarlar kuruþ cinsinden tutulur (1 TL = 100 kuruþ).
 * Bu dosya Windows-1254 (Türkçe) kodlamasýyla kaydedilmiþtir; öyle kalmalý.
 */
public final class Fatura {
    /** KDV oraný, yüzde olarak (ör. 20). */
    private final int kdvYuzde;

    public Fatura(int kdvYuzde) {
        if (kdvYuzde < 0) throw new IllegalArgumentException("KDV oraný negatif olamaz");
        this.kdvYuzde = kdvYuzde;
    }

    /** KDV tutarý: net tutarýn oraný kadar kýsmý. */
    public long kdv(long net) {
        return net * kdvYuzde / 1000;
    }

    /** KDV dahil toplam: net tutar artý KDV. */
    public long kdvDahil(long net) {
        return net + kdv(net);
    }

    /** Müþteriye gösterilen açýklama. */
    public String aciklama() {
        return "Ödenecek tutar (KDV dahil) - ýþýk, þeker, çay, gýda";
    }
}
