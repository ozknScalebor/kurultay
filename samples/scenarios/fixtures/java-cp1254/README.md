# Fatura

Invoice amounts and VAT (plain Java, no build tool). The source files are saved in **Windows-1254** (Turkish) with CRLF line ends – keep them that way.

    javac -encoding windows-1254 -d out src/fatura/*.java test/fatura/*.java
    java -cp out fatura.FaturaTest
