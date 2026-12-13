package siparis;

/** A product with its unit price in lira. */
public final class Urun {
    private final String ad;
    private final double birimFiyat;

    public Urun(String ad, double birimFiyat) {
        if (birimFiyat < 0) throw new IllegalArgumentException("price cannot be negative");
        this.ad = ad;
        this.birimFiyat = birimFiyat;
    }

    public String ad() { return ad; }

    public double birimFiyat() { return birimFiyat; }
}
