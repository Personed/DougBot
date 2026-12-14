/**
 * Which of a page's fields take which of a Vault contact's fields (ADR 0144 §12): by the field's label, in English
 * or Portuguese, with no judge and no model. Pure: a look at the page and a contact in, what to type where out.
 *
 * It only ever answers with fields it recognizes: a label is matched whole (never by a word it contains), so an
 * unknown field is left alone, and a field that reads as a password, a card, a code or a sign-in name never takes a
 * contact's detail, whatever the contact holds.
 */
import type { InputTraits, ScreenElement, ScreenObservation } from "../screen/observation";
import { CONTACT_FIELDS, type VaultContactFields } from "./service";

export type ContactKey = (typeof CONTACT_FIELDS)[number];

/** What a form's field asks for: a contact's field, or one made out of it (a given name, a neighbourhood). */
export const FORM_FIELDS = [...CONTACT_FIELDS, "firstName", "lastName", "neighborhood", "fullAddress"] as const;
export type FormField = (typeof FORM_FIELDS)[number];

/** A form field in the report's words. */
export const FORM_FIELD_WORDS: Record<FormField, string> = {
  fullName: "name",
  company: "company",
  document: "tax id (CPF/CNPJ)",
  email: "email",
  phone: "phone",
  address: "address",
  address2: "address line 2 (complement)",
  city: "city",
  region: "state or region",
  postalCode: "postal code (CEP)",
  country: "country",
  firstName: "first name",
  lastName: "last name",
  neighborhood: "neighbourhood (bairro)",
  fullAddress: "full address",
};

/** The contact field a form field is made from. */
const SOURCE: Record<FormField, readonly ContactKey[]> = {
  fullName: ["fullName"],
  firstName: ["fullName"],
  lastName: ["fullName"],
  company: ["company"],
  document: ["document"],
  email: ["email"],
  phone: ["phone"],
  address: ["address"],
  fullAddress: ["address", "address2", "city", "region", "postalCode", "country"],
  address2: ["address2"],
  neighborhood: [],
  city: ["city"],
  region: ["region"],
  postalCode: ["postalCode"],
  country: ["country"],
};

/** The labels that ask for each field, as `labelWords` leaves them. */
const LABELS: Record<FormField, readonly string[]> = {
  fullName: [
    "name",
    "full name",
    "fullname",
    "complete name",
    "first and last name",
    "first last name",
    "name surname",
    "name and surname",
    "nome",
    "nome completo",
    "nome e sobrenome",
  ],
  firstName: ["first name", "firstname", "fname", "given name", "givenname", "forename", "primeiro nome"],
  lastName: ["last name", "lastname", "lname", "surname", "family name", "familyname", "sobrenome", "ultimo nome"],
  company: [
    "company",
    "company name",
    "companyname",
    "name company",
    "organization",
    "organisation",
    "organization name",
    "organisation name",
    "name organization",
    "business name",
    "legal business name",
    "name business",
    "empresa",
    "nome empresa",
    "nome fantasia",
    "nome comercial",
    "razao social",
    "organizacao",
    "nome organizacao",
  ],
  document: [
    "tax id",
    "taxid",
    "tax id number",
    "tax number",
    "tax identification number",
    "taxpayer id",
    "vat",
    "vat id",
    "vat number",
    "vat registration number",
    "ein",
    "tin",
    "nif",
    "cpf",
    "cnpj",
    "cpf cnpj",
    "cnpj cpf",
    "cpf ou cnpj",
    "cnpj ou cpf",
    "cpf or cnpj",
    "numero cpf",
    "numero cnpj",
    "documento",
    "documento cpf",
    "documento cpf cnpj",
    "numero documento",
    "document number",
  ],
  email: ["email", "email address", "emailaddress", "endereco email", "email id", "correio eletronico"],
  phone: [
    "phone",
    "phone number",
    "phonenumber",
    "telephone",
    "telephone number",
    "tel",
    "mobile",
    "mobile number",
    "mobile phone",
    "mobile phone number",
    "cell phone number",
    "numero telefone celular",
    "contact number",
    "cell",
    "cell phone",
    "cellphone",
    "whatsapp",
    "whatsapp number",
    "telefone",
    "fone",
    "celular",
    "telefone celular",
    "celular whatsapp",
    "telefone whatsapp",
    "phone whatsapp",
    "telefone ou celular",
    "celular ou telefone",
    "numero telefone",
    "numero celular",
    "numero whatsapp",
  ],
  address: [
    "address",
    "street",
    "street address",
    "address line 1",
    "address line one",
    "address 1",
    "address1",
    "addressline1",
    "street address line 1",
    "endereco",
    "endereco linha 1",
    "endereco e numero",
    "rua e numero",
    "logradouro",
    "rua",
    "rua avenida",
  ],
  fullAddress: ["full address", "complete address", "endereco completo"],
  address2: [
    "address line 2",
    "address line two",
    "address 2",
    "address2",
    "addressline2",
    "street address line 2",
    "endereco linha 2",
    "complemento",
    "complemento endereco",
    "apt",
    "apartment",
    "suite",
    "unit",
    "apt suite",
    "apt unit",
    "apartment suite",
    "apt suite etc",
    "apartment suite etc",
    "apartment suite unit etc",
    "complemento bairro",
  ],
  neighborhood: ["bairro", "neighborhood", "neighbourhood"],
  city: ["city", "town", "cidade", "municipio", "locality", "localidade", "town city", "city town", "cidade municipio"],
  region: [
    "state",
    "province",
    "region",
    "state province",
    "state or province",
    "state region",
    "state province region",
    "provincia",
    "estado",
    "uf",
    "estado uf",
  ],
  postalCode: [
    "zip",
    "zip code",
    "zipcode",
    "postal code",
    "postalcode",
    "postcode",
    "post code",
    "zip postal code",
    "zip or postal code",
    "postal zip code",
    "zip postcode",
    "cep",
    "codigo postal",
  ],
  country: ["country", "pais", "country region", "country or region", "pais regiao"],
};

const BY_LABEL = new Map<string, FormField>(
  (Object.entries(LABELS) as [FormField, readonly string[]][]).flatMap(([field, labels]) =>
    labels.map((label) => [label, field] as const),
  ),
);

/** Words a label carries that say nothing about what it asks for. */
const FILLER = new Set(
  "the your a an o os seu sua de do da dos das of best melhor please enter informe digite insira preencha field campo optional opcional required obrigatorio new novo nova here aqui".split(
    " ",
  ),
);

/** Words that say which of a form's blocks a field is in ("billing", "de entrega"): left out on a second try. */
const QUALIFIERS = new Set(
  "billing shipping delivery mailing entrega cobranca faturamento work office trabalho home residencial personal pessoal contact contato primary principal main current atual confirm confirme confirmar confirmation confirmacao repeat repita reenter re again novamente".split(
    " ",
  ),
);
/** Qualifiers that name the company: "company email" is an email, but "company name" is never a person's name. */
const COMPANY_QUALIFIERS = new Set([
  "company",
  "empresa",
  "business",
  "comercial",
  "corporate",
  "corporativo",
  "professional",
  "profissional",
]);
const PERSON_NAMES: ReadonlySet<FormField> = new Set(["fullName", "firstName", "lastName"]);

/** Parts of a label that only say how to write the value. */
const HOW_TO =
  /\b(com ddd|with area code|including area code|somente numeros|apenas numeros|numbers only|digits only)\b/g;

/** A label's text without accents, case or punctuation; camel case and `snake_case` names read as words. */
function plain(text: string): string {
  return text
    .replace(/whatsapp/gi, "whatsapp")
    .replace(/\bn[º°]\.?/gi, "numero ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\be[\s_-]mail/g, "email")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const words = (text: string) => text.split(" ").filter((w) => w && !FILLER.has(w));

/** The field a label asks for, or null (not one this fills). */
export function formFieldOf(label: string): FormField | null {
  const main = plain(label.replace(/\([^)]*\)/g, " ")).replace(HOW_TO, " ");
  const all = words(main);
  if (all.length === 0 || all.length > 8) return null;
  const exact = BY_LABEL.get(all.join(" "));
  if (exact) return exact;
  const rest = all.filter((w) => !QUALIFIERS.has(w));
  const bare = rest.length > 0 && rest.length < all.length ? BY_LABEL.get(rest.join(" ")) : undefined;
  if (bare) return bare;
  const noCompany = rest.filter((w) => !COMPANY_QUALIFIERS.has(w));
  if (noCompany.length === 0 || noCompany.length === rest.length) return null;
  const field = BY_LABEL.get(noCompany.join(" "));
  return field && !PERSON_NAMES.has(field) ? field : null;
}

/** Words that mark a field no contact detail goes into: a password, a card, a code, a bank, a sign-in name. */
const SENSITIVE_WORDS = new Set(
  "password passwords passwd pwd passcode senha senhas contrasena pin otp 2fa mfa cvv cvc csc card cards cardholder cardnumber cartao cartoes cc credit credito debit debito expiry expiration expires expire validade vencimento iban routing swift pix token secret captcha username usuario login ssn".split(
    " ",
  ),
);
const SENSITIVE_PHRASES =
  /\b(one time|verification|verificacao|security code|account number|numero (da )?conta|conta bancaria|api key|user name|user id|social security)\b/;
/** A "code" that is a code to type, not a postal, area or country one. */
const ANY_CODE = /\b(code|codigo)\b/;
const PLACE_CODE =
  /\b(zip code|postal code|post code|codigo postal|area code|country code|codigo (de )?area|codigo (do )?pais)\b/g;

/** Whether a label reads as a field contact details never go into. */
export function sensitiveLabel(label: string): boolean {
  const text = plain(label);
  if (!text) return false;
  if (text.split(" ").some((w) => SENSITIVE_WORDS.has(w))) return true;
  if (SENSITIVE_PHRASES.test(text)) return true;
  return ANY_CODE.test(text.replace(PLACE_CODE, " "));
}

/** A group a field sits in that is a payment card's: nothing in it is filled, a name or a postal code included. */
const CARD_PLACE = /\b(card|cartao|cartoes|credit|credito|debit|debito|cvv)\b/;

/** Roles a contact detail can be written into. A search box is not one. */
const FILLABLE = new Set(["textbox", "combobox", "listbox", "spinbutton"]);

export interface FormInput {
  ref: string;
  role: string;
  /** The field's label (page text). */
  name: string;
  /** What it holds now ("" when empty or when a list shows its placeholder). */
  value: string;
  /** A list's options, when the page shows them. */
  options: string[] | null;
  required: boolean;
  /** A password, card, code or sign-in field: never filled. */
  sensitive: boolean;
  /** Read only: it can say a detail already, and is never written. */
  locked: boolean;
  /** Which field this is across looks, whose numbers may change: its role, label and place among those alike. */
  key: string;
}

const LINE = /^-\s+[A-Za-z][\w-]*(?:\s+"(?:[^"\\]|\\.)*")?((?:\s*\[[^\]]*\])*)\s*(?::\s*(.*))?$/;
const OPTION = /^-\s+(?:option|menuitem)\s+"((?:[^"\\]|\\.)*)"((?:\s*\[[^\]]*\])*)/;
/** A list's options written after its value, as the person's browser reads a `select`. */
const INLINE_OPTIONS = /\s*\(options:\s*(.*?)\s*(?:…)?\)\s*$/;
const PLACEHOLDER = /^(|[-–—.\s]+|(select|selecione|selecionar|choose|escolha|escolher|pick)\b.*)$/;

const attrsOf = (brackets: string) => brackets.toLowerCase().replace(/[[\]]/g, ",");
const has = (attrs: string, name: string) => new RegExp(`(^|,)\\s*${name}\\s*(?=,|=true|$)`).test(attrs);

/** A list's options on the lines under it (indented further). */
function childOptions(lines: string[], index: number): { names: string[]; selected: string | null } {
  const depth = (line: string) => line.length - line.trimStart().length;
  const own = depth(lines[index] ?? "");
  const names: string[] = [];
  let selected: string | null = null;
  for (let i = index + 1; i < lines.length; i++) {
    const line = lines[i] as string;
    if (depth(line) <= own) break;
    const m = OPTION.exec(line.trim());
    if (!m) continue;
    const name = (m[1] as string).replace(/\\(.)/g, "$1");
    names.push(name);
    if (has(attrsOf(m[2] ?? ""), "selected")) selected = name;
  }
  return { names, selected };
}

function inputOf(o: ScreenObservation, e: ScreenElement): Omit<FormInput, "key"> | null {
  if (!FILLABLE.has(e.role)) return null;
  const m = LINE.exec(e.line);
  const attrs = attrsOf(m?.[1] ?? "");
  if (has(attrs, "disabled")) return null;
  let value = (m?.[2] ?? "").trim();
  let options: string[] | null = null;
  if (e.role === "combobox" || e.role === "listbox") {
    const inline = INLINE_OPTIONS.exec(value);
    if (inline) {
      options = (inline[1] as string).split(" | ").filter(Boolean);
      value = value.slice(0, inline.index).trim();
    } else {
      const below = childOptions(o.lines, e.index);
      if (below.names.length > 0) {
        options = below.names;
        value ||= below.selected ?? "";
      }
    }
    // A list showing its own label or another field's ("Estado", "UF") has nothing chosen.
    if (options && (PLACEHOLDER.test(plain(value)) || plain(value) === plain(e.name) || formFieldOf(value))) value = "";
  }
  const sensitive =
    has(attrs, "protected") ||
    sensitiveLabel(e.name) ||
    value.startsWith("••") ||
    e.context.some((place) => CARD_PLACE.test(plain(place)));
  // An input mask with nothing typed in it yet ("(__) _____-____").
  if (!/[\p{L}\p{N}]/u.test(value)) value = "";
  return {
    ref: e.ref,
    role: e.role,
    name: e.name,
    value,
    options,
    required: has(attrs, "required") || /\*\s*:?\s*$/.test(e.name),
    sensitive,
    locked: has(attrs, "readonly"),
  };
}

const PROTECTED_AUTOCOMPLETE = /(^|\s)(current-password|new-password|one-time-code|cc-[a-z-]+)(\s|$)/;

/**
 * A field with what the page's own input says of it, which a snapshot may leave out: a password input, or one marked
 * for a password, a one-time code or a card, is sensitive whatever its label. A `username` one is a sign-in's name,
 * but for the email or phone many sites sign in with.
 */
export function withTraits(input: FormInput, field: FormField | null, traits: InputTraits | undefined): FormInput {
  if (!traits) return input;
  const auto = traits.autocomplete.toLowerCase();
  const signInName = /(^|\s)username(\s|$)/.test(auto) && field !== "email" && field !== "phone";
  const sensitive =
    input.sensitive || traits.type.toLowerCase() === "password" || PROTECTED_AUTOCOMPLETE.test(auto) || signInName;
  return { ...input, sensitive, locked: input.locked || traits.readOnly };
}

/** The fields of a look at the page that something could be written into, in page order. */
export function formInputs(o: ScreenObservation): FormInput[] {
  const seen = new Map<string, number>();
  const out: FormInput[] = [];
  for (const e of o.elements) {
    const input = inputOf(o, e);
    if (!input) continue;
    const alike = `${input.role}|${input.name}`;
    const nth = seen.get(alike) ?? 0;
    seen.set(alike, nth + 1);
    out.push({ ...input, key: `${alike}|${nth}` });
  }
  return out;
}

const filled = (v: string | undefined) => v?.trim() || null;

/** Brazil's and the United States' states: a list or a two-letter field takes either the name or the code. */
const BR_STATES =
  "AC:acre,AL:alagoas,AP:amapa,AM:amazonas,BA:bahia,CE:ceara,DF:distrito federal,ES:espirito santo,GO:goias,MA:maranhao,MT:mato grosso,MS:mato grosso do sul,MG:minas gerais,PA:para,PB:paraiba,PR:parana,PE:pernambuco,PI:piaui,RJ:rio de janeiro,RN:rio grande do norte,RS:rio grande do sul,RO:rondonia,RR:roraima,SC:santa catarina,SP:sao paulo,SE:sergipe,TO:tocantins";
const US_STATES =
  "AL:alabama,AK:alaska,AZ:arizona,AR:arkansas,CA:california,CO:colorado,CT:connecticut,DE:delaware,DC:district of columbia,FL:florida,GA:georgia,HI:hawaii,ID:idaho,IL:illinois,IN:indiana,IA:iowa,KS:kansas,KY:kentucky,LA:louisiana,ME:maine,MD:maryland,MA:massachusetts,MI:michigan,MN:minnesota,MS:mississippi,MO:missouri,MT:montana,NE:nebraska,NV:nevada,NH:new hampshire,NJ:new jersey,NM:new mexico,NY:new york,NC:north carolina,ND:north dakota,OH:ohio,OK:oklahoma,OR:oregon,PA:pennsylvania,RI:rhode island,SC:south carolina,SD:south dakota,TN:tennessee,TX:texas,UT:utah,VT:vermont,VA:virginia,WA:washington,WV:west virginia,WI:wisconsin,WY:wyoming";
const pairsOf = (table: string) =>
  table.split(",").map((pair) => {
    const [code, name] = pair.split(":") as [string, string];
    return [code.toLowerCase(), name] as const;
  });
const STATES = [pairsOf(BR_STATES), pairsOf(US_STATES)] as const;

/** Countries as people and sites write them. */
const COUNTRIES = [
  "br,bra,brasil,brazil",
  "us,usa,united states,united states of america,estados unidos,estados unidos da america,eua",
  "pt,prt,portugal",
  "gb,uk,gbr,united kingdom,great britain,reino unido",
  "ca,can,canada",
  "mx,mex,mexico",
  "ar,arg,argentina",
  "cl,chl,chile",
  "co,col,colombia",
  "pe,per,peru",
  "uy,ury,uruguay,uruguai",
  "py,pry,paraguay,paraguai",
  "es,esp,spain,espana,espanha",
  "fr,fra,france,franca",
  "de,deu,germany,deutschland,alemanha",
  "it,ita,italy,italia",
  "nl,nld,netherlands,holanda,paises baixos",
  "ie,irl,ireland,irlanda",
  "ch,che,switzerland,suica",
  "au,aus,australia",
  "jp,jpn,japan,japao",
  "cn,chn,china",
  "in,ind,india",
].map((group) => group.split(","));

/** Every way to write what a list's option may say for this value. */
function spellings(field: FormField, value: string): Set<string> {
  const own = plain(value);
  const out = new Set([own]);
  if (field === "country") for (const group of COUNTRIES) if (group.includes(own)) for (const s of group) out.add(s);
  if (field === "region") {
    for (const table of STATES) {
      for (const [code, name] of table) {
        if (own === code || own === name) out.add(code).add(name);
      }
    }
  }
  return out;
}

/** The one option that says `value`, as the list writes it, or null (none, or more than one could). */
export function optionFor(field: FormField, value: string, options: readonly string[]): string | null {
  const wanted = spellings(field, value);
  const whole = options.filter((o) => wanted.has(plain(o)));
  if (whole.length > 0) return whole[0] as string;
  // "SP - São Paulo", "São Paulo (SP)", "Brazil (BR)": one of an option's parts.
  const part = options.filter((o) => o.split(/\s[-–—]\s|[()/|]/).some((p) => plain(p) && wanted.has(plain(p))));
  return part.length === 1 ? (part[0] as string) : null;
}

/** A neighbourhood the contact's address names as one ("bairro Centro", "Bairro: Centro"). */
function neighborhoodIn(contact: VaultContactFields): string | null {
  for (const line of [contact.address2, contact.address]) {
    const m = /\bbairro\b\s*:?\s*([^,;|–—]+?)(?=\s+-\s|[,;|–—]|$)/i.exec(line ?? "");
    if (m?.[1]?.trim()) return m[1].trim();
  }
  return null;
}

/** What goes into a field that asks for `field`, or null when the contact doesn't hold it. */
export function contactValue(contact: VaultContactFields, field: FormField, label = ""): string | null {
  const name = contact.fullName?.trim().split(/\s+/) ?? [];
  switch (field) {
    case "firstName":
      return name[0] || null;
    case "lastName":
      return name.slice(1).join(" ") || null;
    case "neighborhood":
      return neighborhoodIn(contact);
    case "fullAddress":
      if (!filled(contact.address)) return null;
      return SOURCE.fullAddress
        .map((k) => filled(contact[k]))
        .filter(Boolean)
        .join(", ");
    case "document": {
      const value = filled(contact.document);
      if (!value) return null;
      // A field for one kind of Brazilian tax id never takes the other (11 characters a person's, 14 a company's).
      const asks = plain(label).split(" ");
      const size = value.replace(/[^a-z0-9]/gi, "").length;
      if (asks.includes("cpf") && !asks.includes("cnpj") && size !== 11) return null;
      if (asks.includes("cnpj") && !asks.includes("cpf") && size !== 14) return null;
      return value;
    }
    case "region": {
      const value = filled(contact.region);
      if (!value || !plain(label).split(" ").includes("uf")) return value;
      const code = STATES[0].find(([, state]) => state === plain(value))?.[0];
      return code ? code.toUpperCase() : value;
    }
    default:
      return filled(contact[field]);
  }
}

/** Whether a field already says `value` (a number is compared by its characters, not its mask). */
function same(field: FormField, has: string, value: string): boolean {
  if (field === "document" || field === "phone" || field === "postalCode") {
    const bare = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, "");
    return bare(has) === bare(value);
  }
  return plain(has) === plain(value);
}

/**
 * - `fill`: empty (or a list on another choice), and the contact holds it.
 * - `already`: it says that already.
 * - `kept`: a field someone wrote something else in: left as it is.
 * - `missing`: empty, and the contact doesn't hold it.
 * - `no_option`: the contact holds it, and no option of the list says it.
 */
export type ContactEntryState = "fill" | "already" | "kept" | "missing" | "no_option";

export interface ContactEntry {
  field: FormField;
  input: FormInput;
  state: ContactEntryState;
  /** `fill`: how, and what (a list's own words for it). A list the page doesn't show is tried as one, then typed. */
  action?: { kind: "fill" | "select"; text: string };
}

export interface ContactPlan {
  entries: ContactEntry[];
  /** Fields the contact holds that no field on the page asks for. */
  unplaced: ContactKey[];
  /** Other required fields still empty (not contact details), by their numbers. */
  otherRequired: string[];
}

/** Most fields one detail goes into on a page: billing and shipping, or an email and its confirmation. */
export const MAX_FIELDS_PER_DETAIL = 2;

/**
 * What a contact would do to these fields. `mapped`: fields the agent named itself, by their `key`, which take what it
 * said whatever their label (never a sensitive one: the caller refuses those).
 */
export function planContactForm(
  inputs: readonly FormInput[],
  contact: VaultContactFields,
  mapped: ReadonlyMap<string, FormField> = new Map(),
): ContactPlan {
  const named = new Set(mapped.values());
  const recognized = inputs.flatMap((input) => {
    if (input.sensitive) return [];
    const explicit = mapped.get(input.key);
    if (explicit) return [{ input, field: explicit, explicit: true }];
    const field = formFieldOf(input.name);
    // A field the agent named elsewhere is where that detail goes.
    return field && !named.has(field) ? [{ input, field, explicit: false }] : [];
  });
  const asks = new Set(recognized.map((r) => r.field));
  const count = new Map<FormField, number>();
  const entries: ContactEntry[] = [];
  for (const r of recognized) {
    let field = r.field;
    if (!r.explicit) {
      // "Nome" beside "Sobrenome" (or "Name" beside "Last name") is the first name.
      const bare = words(plain(r.input.name)).filter((w) => !QUALIFIERS.has(w));
      if (field === "fullName" && asks.has("lastName") && /^(name|nome)$/.test(bare.join(" "))) field = "firstName";
      // A "full address" beside fields for its parts takes the street alone.
      if (field === "fullAddress" && (asks.has("city") || asks.has("postalCode"))) field = "address";
      const n = (count.get(field) ?? 0) + 1;
      count.set(field, n);
      if (n > MAX_FIELDS_PER_DETAIL) continue;
    }
    const entry = entryOf(contact, field, r.input);
    if (entry) entries.push(entry);
  }
  const used = new Set(entries.flatMap((e) => SOURCE[e.field]));
  const taken = new Set(entries.map((e) => e.input.key));
  return {
    entries,
    unplaced: CONTACT_FIELDS.filter((k) => filled(contact[k]) && !used.has(k)),
    otherRequired: inputs
      .filter((i) => i.required && !i.value && !i.sensitive && !i.locked && !taken.has(i.key))
      .map((i) => i.ref),
  };
}

/**
 * Null: there is nothing to say or ask. The field holds something the contact has nothing for, or can't be typed in
 * and doesn't hold the detail.
 */
function entryOf(contact: VaultContactFields, field: FormField, given: FormInput): ContactEntry | null {
  // A phone field a site starts with the country's code alone holds nothing yet.
  const prefix = field === "phone" && /^\+\d{1,3}$/.test(given.value.replace(/[\s()._-]/g, ""));
  const input = prefix ? { ...given, value: "" } : given;
  const value = contactValue(contact, field, input.name);
  const list = input.role === "combobox" || input.role === "listbox";
  if (!value) return input.value || input.locked ? null : { field, input, state: "missing" };
  if (input.options) {
    const option = optionFor(field, value, input.options);
    if (!option) return input.locked ? null : { field, input, state: "no_option" };
    if (input.value && same(field, input.value, option)) return { field, input, state: "already" };
    if (input.locked) return input.value ? { field, input, state: "kept" } : null;
    return { field, input, state: "fill", action: { kind: "select", text: option } };
  }
  if (input.value) return { field, input, state: same(field, input.value, value) ? "already" : "kept" };
  if (input.locked) return null;
  return { field, input, state: "fill", action: { kind: list ? "select" : "fill", text: value } };
}

/** Details a page may act on by itself once they are in: it looks the address up, or loads another list. */
const LOOKUP_TRIGGERS: ReadonlySet<FormField> = new Set(["country", "postalCode", "region"]);
/** The parts of an address such a lookup writes: there the saved contact wins over what the page put. */
const LOOKED_UP: ReadonlySet<FormField> = new Set([
  "address",
  "address2",
  "fullAddress",
  "neighborhood",
  "city",
  "region",
  "country",
]);

/** Whether writing these may make the page rewrite or reveal other fields. */
export const startsLookup = (entries: readonly ContactEntry[]) => entries.some((e) => LOOKUP_TRIGGERS.has(e.field));

/**
 * The order to write in: the country first (changing it reloads a form), then the postal code (a site that fills the
 * street from it is then written over with the saved address), then the rest as the page has them.
 */
export function fillOrder(entries: readonly ContactEntry[]): ContactEntry[] {
  const rank = (e: ContactEntry) => (e.field === "country" ? 0 : e.field === "postalCode" ? 1 : 2);
  return [...entries].sort((a, b) => rank(a) - rank(b));
}

/**
 * What is still to write once the page reacted to the first pass (`now`: the plan on the screen as it is then): fields
 * it revealed or loaded the options of, and parts of the address it wrote over. Never over what a person had written
 * before the fill began.
 */
export function contactRewrites(
  contact: VaultContactFields,
  first: ContactPlan,
  now: ContactPlan,
  written: ReadonlyMap<string, string>,
  failed: ReadonlySet<string>,
): ContactEntry[] {
  const before = new Map(first.entries.map((e) => [e.input.key, e.state]));
  return now.entries.flatMap((e): ContactEntry[] => {
    const { key } = e.input;
    if (failed.has(key)) return [];
    const lookedUp = LOOKED_UP.has(e.field);
    if (e.state === "fill") return !written.has(key) || lookedUp ? [e] : [];
    if (e.state !== "kept" || !lookedUp || e.input.locked || before.get(key) === "kept") return [];
    const text = contactValue(contact, e.field, e.input.name);
    if (!text) return [];
    const list = e.input.role === "combobox" || e.input.role === "listbox";
    return [{ ...e, state: "fill", action: { kind: list ? "select" : "fill", text } }];
  });
}

/** A Brazilian or North American number without its country's code, which a national mask has no room for. */
export function nationalPhone(phone: string): string | null {
  return /^\+\s*(?:55|1)[\s.-]*(?=[(\d])(.{8,})$/.exec(phone.trim())?.[1] ?? null;
}

/** Whether a field still says what was written into it: a page may refuse it, rewrite it or cut it with a mask. */
export function stillHolds(field: FormField, has: string, written: string): boolean {
  if (!has) return false;
  if (LOOKED_UP.has(field)) return same(field, has, written);
  if (field !== "phone" && field !== "document" && field !== "postalCode") return true;
  // A mask may add or leave out a country's code; it must not drop or move the number's other characters.
  const bare = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, "");
  const [a, b] = [bare(has), bare(written)];
  return a === b || (Math.min(a.length, b.length) >= 8 && (a.endsWith(b) || b.endsWith(a)));
}

export interface ContactOutcome {
  filled: ContactEntry[];
  already: ContactEntry[];
  kept: ContactEntry[];
  missing: ContactEntry[];
  noOption: ContactEntry[];
  /** The page didn't take what was written, or didn't keep it. */
  failed: ContactEntry[];
  /** Fields the contact holds nothing for, which the page filled by itself (from the postal code). */
  byPage: ContactEntry[];
  unplaced: ContactKey[];
  otherRequired: string[];
}

/**
 * What came of a fill, read from the screen as it is at its end (`inputs`, and `last`, the plan on them): a field is
 * `filled` only while it still says what was written. `written`: what went into each field, by its key.
 */
export function contactOutcome(
  contact: VaultContactFields,
  first: ContactPlan,
  last: ContactPlan,
  inputs: readonly FormInput[],
  written: ReadonlyMap<string, string>,
  failed: ReadonlySet<string>,
): ContactOutcome {
  const was = new Map(first.entries.map((e) => [e.input.key, e]));
  const is = new Map(last.entries.map((e) => [e.input.key, e]));
  const fields = new Map(inputs.map((i) => [i.key, i]));
  const out: ContactOutcome = {
    filled: [],
    already: [],
    kept: [],
    missing: [],
    noOption: [],
    failed: [],
    byPage: [],
    unplaced: [],
    otherRequired: last.otherRequired,
  };
  const bucket = { already: out.already, kept: out.kept, missing: out.missing, no_option: out.noOption };
  const listed: ContactEntry[] = [];
  const put = (list: ContactEntry[], e: ContactEntry) => {
    list.push(e);
    listed.push(e);
  };
  for (const key of new Set([...was.keys(), ...is.keys()])) {
    const before = was.get(key);
    const after = is.get(key);
    const e = (after ?? before) as ContactEntry;
    const field = fields.get(key);
    const text = written.get(key);
    if (failed.has(key)) put(out.failed, e);
    else if (text !== undefined) {
      // A field that is gone (the form moved on) took it.
      put(!field || stillHolds(e.field, field.value, text) ? out.filled : out.failed, e);
    } else if (after) {
      // Still to write only when the fill stopped before it.
      if (after.state !== "fill") put(bucket[after.state], after);
    } else if (before && before.state !== "fill") {
      if (before.state !== "missing") put(bucket[before.state], before);
      else if (field?.value) put(out.byPage, { ...before, input: field });
    }
  }
  const used = new Set(listed.flatMap((e) => SOURCE[e.field]));
  out.unplaced = CONTACT_FIELDS.filter((k) => filled(contact[k]) && !used.has(k));
  return out;
}
