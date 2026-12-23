import { strToU8, zipSync } from "fflate"

// Synthetic package with a replacement, a range spanning runs and a threaded reply.
export function reviewPreviewFixture() {
  const namespaces =
    'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"'
  const metadata = 'w:author="Administrator" w:date="2026-01-01T09:00:00Z"'
  const rels = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  const relationships = (content: string) =>
    strToU8(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${content}</Relationships>`,
    )
  return zipSync({
    "[Content_Types].xml": strToU8(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
      <Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>
      <Override PartName="/word/commentsExtended.xml" ContentType="application/vnd.ms-word.commentsExtended+xml"/>
    </Types>`),
    "_rels/.rels": relationships(`<Relationship Id="rId1" Type="${rels}/officeDocument" Target="word/document.xml"/>`),
    "word/_rels/document.xml.rels":
      relationships(`<Relationship Id="rId1" Type="${rels}/comments" Target="comments.xml"/>
      <Relationship Id="rId2" Type="http://schemas.microsoft.com/office/2011/relationships/commentsExtended" Target="commentsExtended.xml"/>`),
    "word/document.xml": strToU8(`<w:document ${namespaces}><w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Payment terms</w:t></w:r></w:p>
      <w:p><w:r><w:t xml:space="preserve">Payment is due within </w:t></w:r>
        <w:del w:id="1" ${metadata}><w:r><w:delText>30 days</w:delText></w:r></w:del>
        <w:ins w:id="2" ${metadata}><w:r><w:t>15 days</w:t></w:r></w:ins>
        <w:r><w:t xml:space="preserve"> of </w:t></w:r><w:commentRangeStart w:id="5"/>
        <w:r><w:t xml:space="preserve">invoice </w:t></w:r><w:r><w:t>receipt</w:t></w:r>
        <w:commentRangeEnd w:id="5"/><w:r><w:commentReference w:id="5"/></w:r><w:r><w:t>.</w:t></w:r>
      </w:p>
      <w:p><w:r><w:t>All amounts are in USD.</w:t></w:r></w:p>
    </w:body></w:document>`),
    "word/comments.xml": strToU8(`<w:comments ${namespaces}>
      <w:comment w:id="5" ${metadata}><w:p w14:paraId="0000000A"><w:r><w:t>Confirm the receipt date.</w:t></w:r></w:p></w:comment>
      <w:comment w:id="6" ${metadata}><w:p w14:paraId="0000000B"><w:r><w:t>Use the email timestamp.</w:t></w:r></w:p></w:comment>
    </w:comments>`),
    "word/commentsExtended.xml":
      strToU8(`<w15:commentsEx xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml">
      <w15:commentEx w15:paraId="0000000A"/><w15:commentEx w15:paraId="0000000B" w15:paraIdParent="0000000A"/>
    </w15:commentsEx>`),
  })
}
