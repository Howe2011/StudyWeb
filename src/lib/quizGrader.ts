import { stripInlineRichTags } from './inlineTextUtils.ts';

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'of', 'in', 'on', 'at', 'to', 'for', 'and', 'or', 'by', 'is',
  'are', 'was', 'were', 'be', 'being', 'been', 'it', 'its', 'with', 'from', 'that',
  'this', 'these', 'those', 'as', 'into', 'between', 'which', 'who', 'whom', 'whose',
  'what', 'when', 'where', 'why', 'how', 'their', 'they', 'them', 'there', 'here',
  'then', 'than', 'also', 'very', 'some', 'such', 'because', 'due', 'so', 'thus',
  'therefore', 'called', 'known', 'means', 'mean', 'meaning', 'refers', 'refer',
  'used', 'using', 'use', 'made', 'make', 'makes', 'having', 'have', 'has', 'had',
  'do', 'does', 'did', 'can', 'could', 'would', 'should', 'will', 'may', 'might',
  'about', 'around', 'roughly', 'approx', 'approximately', 'etc', 'eg', 'ie', 'that',
  'really', 'just', 'quite', 'basically', 'simply', 'actually', 'usually', 'often',
  'we', 'you', 'he', 'she', 'him', 'her', 'his', 'our', 'your', 'my', 'me',
]);

const NEGATION_WORDS = new Set([
  'not', 'no', 'never', 'without', 'none', 'neither', 'nor', 'nothing', 'nowhere',
  'hardly', 'scarcely',
]);

// Generic classifier nouns that shouldn't sink a short 2-word official answer on their own
const GENERIC_NOUNS = new Set([
  'party', 'republic', 'empire', 'kingdom', 'state', 'nation', 'country',
  'treaty', 'act', 'law', 'bill', 'policy', 'plan', 'system', 'method',
  'process', 'effect', 'cause', 'theory', 'model', 'principle', 'rule',
  'group', 'movement', 'period', 'era', 'war', 'battle', 'crisis',
  'cell', 'molecule', 'reaction', 'rate', 'level', 'energy', 'force',
  'person', 'leader', 'people', 'event', 'year', 'date', 'factor',
  'type', 'form', 'stage', 'phase', 'unit', 'gas', 'liquid', 'solid',
]);

const MONTHS: Record<string, string> = {
  jan: '01', january: '01',
  feb: '02', february: '02',
  mar: '03', march: '03',
  apr: '04', april: '04',
  may: '05',
  jun: '06', june: '06',
  jul: '07', july: '07',
  aug: '08', august: '08',
  sep: '09', sept: '09', september: '09',
  oct: '10', october: '10',
  nov: '11', november: '11',
  dec: '12', december: '12',
};

const NUMBER_WORDS: Record<string, string> = {
  zero: '0',
  one: '1', first: '1',
  two: '2', second: '2',
  three: '3', third: '3',
  four: '4', fourth: '4',
  five: '5', fifth: '5',
  six: '6', sixth: '6',
  seven: '7', seventh: '7',
  eight: '8', eighth: '8',
  nine: '9', ninth: '9',
  ten: '10', tenth: '10',
  eleven: '11', eleventh: '11',
  twelve: '12', twelfth: '12',
  thirteen: '13',
  fourteen: '14',
  fifteen: '15',
  sixteen: '16',
  seventeen: '17',
  eighteen: '18',
  nineteen: '19',
  twenty: '20',
  thirty: '30',
  forty: '40',
  fifty: '50',
  sixty: '60',
  seventy: '70',
  eighty: '80',
  ninety: '90',
  hundred: '100',
  thousand: '1000',
  half: '50 percent',
  quarter: '25 percent',
  double: '2x',
  triple: '3x',
};

const ROMAN_MAP: Record<string, string> = {
  i: '1',
  ii: '2',
  iii: '3',
  iv: '4',
  v: '5',
  vi: '6',
  vii: '7',
  viii: '8',
  ix: '9',
  x: '10',
  xi: '11',
  xii: '12',
};

const CONTRACTIONS: Array<[RegExp, string]> = [
  [/\b(?:don't|dont)\b/g, 'do not'],
  [/\b(?:doesn't|doesnt)\b/g, 'does not'],
  [/\b(?:didn't|didnt)\b/g, 'did not'],
  [/\b(?:can't|cant|cannot)\b/g, 'can not'],
  [/\b(?:won't|wont)\b/g, 'will not'],
  [/\b(?:isn't|isnt)\b/g, 'is not'],
  [/\b(?:aren't|arent)\b/g, 'are not'],
  [/\b(?:wasn't|wasnt)\b/g, 'was not'],
  [/\b(?:weren't|werent)\b/g, 'were not'],
  [/\b(?:haven't|havent)\b/g, 'have not'],
  [/\b(?:hasn't|hasnt)\b/g, 'has not'],
  [/\b(?:hadn't|hadnt)\b/g, 'had not'],
  [/\b(?:couldn't|couldnt)\b/g, 'could not'],
  [/\b(?:wouldn't|wouldnt)\b/g, 'would not'],
  [/\b(?:shouldn't|shouldnt)\b/g, 'should not'],
  [/\b(?:mustn't|mustnt)\b/g, 'must not'],
  [/\bit's\b/g, 'it is'],
  [/\b(?:that's|thats)\b/g, 'that is'],
  [/\b(?:there's|theres)\b/g, 'there is'],
  [/\b(?:they're|theyre)\b/g, 'they are'],
  [/\b(?:you're|youre)\b/g, 'you are'],
  [/\bwe're\b/g, 'we are'],
  [/\b(?:we've|weve)\b/g, 'we have'],
  [/\b(?:they've|theyve)\b/g, 'they have'],
  [/\b(?:i've|ive)\b/g, 'i have'],
  [/\b(?:i'm|im)\b/g, 'i am'],
];

// Strictly equivalent abbreviations & canonical forms (safe for fastLocalQuizCheck & MCQ)
const ABBREV_EQUIV: Record<string, string> = {
  usa: 'united states',
  us: 'united states',
  uk: 'united kingdom',
  gb: 'united kingdom',
  britain: 'united kingdom',
  british: 'united kingdom',
  ussr: 'soviet union',
  un: 'united nations',
  eu: 'european union',
  nato: 'north atlantic treaty organization',
  who: 'world health organization',
  imf: 'international monetary fund',
  ww1: 'world war 1',
  wwi: 'world war 1',
  ww2: 'world war 2',
  wwii: 'world war 2',
  bc: 'bce',
  ad: 'ce',
  pm: 'prime minister',
  mp: 'member of parliament',
  govt: 'government',
  gov: 'government',
  econ: 'economy',
  rev: 'revolution',
  indep: 'independence',
  const: 'constitution',
  pop: 'population',
  temp: 'temperature',
  conc: 'concentration',
  diff: 'difference',
  info: 'information',
  eq: 'equation',
  approx: 'approximately',
  max: 'maximum',
  min: 'minimum',
  vol: 'volume',
  freq: 'frequency',
  avg: 'average',
  std: 'standard',
  dev: 'development',
  org: 'organization',
  nat: 'national',
  intl: 'international',
  agri: 'agriculture',
  ind: 'industry',
  manuf: 'manufacturing',
  bio: 'biology',
  chem: 'chemistry',
  phys: 'physics',
  geo: 'geography',
  hist: 'history',
  psych: 'psychology',
  soc: 'sociology',
  dna: 'deoxyribonucleic acid',
  rna: 'ribonucleic acid',
  mrna: 'messenger ribonucleic acid',
  atp: 'adenosine triphosphate',
  adp: 'adenosine diphosphate',
  co2: 'carbon dioxide',
  o2: 'oxygen',
  h2o: 'water',
  nacl: 'sodium chloride',
  hcl: 'hydrochloric acid',
  naoh: 'sodium hydroxide',
  nh3: 'ammonia',
  ch4: 'methane',
  h2so4: 'sulfuric acid',
  gdp: 'gross domestic product',
  gnp: 'gross national product',
  cpu: 'central processing unit',
  gpu: 'graphics processing unit',
  ram: 'random access memory',
  rom: 'read only memory',
  mar: 'memory address register',
  mdr: 'memory data register',
  alu: 'arithmetic logic unit',
  cu: 'control unit',
  lan: 'local area network',
  wan: 'wide area network',
  os: 'operating system',
  ui: 'user interface',
  url: 'uniform resource locator',
  html: 'hypertext markup language',
  css: 'cascading style sheets',
  sql: 'structured query language',
  ip: 'internet protocol',
  dns: 'domain name system',
  ssd: 'solid state drive',
  hdd: 'hard disk drive',
  uv: 'ultraviolet',
  ir: 'infrared',
  ke: 'kinetic energy',
  ek: 'kinetic energy',
  gpe: 'gravitational potential energy',
  ep: 'potential energy',
  emf: 'electromotive force',
  ac: 'alternating current',
  dc: 'direct current',
  semi: 'partially',
  semipermeable: 'partially permeable',
  pct: 'percent',
  america: 'united states',
  american: 'united states',
  russia: 'soviet union',
  russian: 'soviet union',
};

// Multi-word phrasal verbs & everyday phrases normalized ONLY during rough semantic checking
const ROUGH_PHRASES: Array<[RegExp, string]> = [
  [/\b(?:go|goes|going|went|gone)\s+up\b/g, 'increase'],
  [/\b(?:go|goes|going|went|gone)\s+down\b/g, 'decrease'],
  [/\b(?:break|breaks|breaking|broke|broken)\s+down\b/g, 'decompose'],
  [/\b(?:speed|speeds|speeding|sped)\s+up\b/g, 'accelerate'],
  [/\b(?:slow|slows|slowing|slowed)\s+down\b/g, 'decelerate'],
  [/\b(?:set|sets|setting)\s+up\b/g, 'create'],
  [/\b(?:get|gets|getting|got)\s+rid\s+of\b/g, 'remove'],
  [/\b(?:take|takes|taking|took|taken)\s+away\b/g, 'remove'],
  [/\b(?:take|takes|taking|took|taken)\s+in\b/g, 'absorb'],
  [/\b(?:soak|soaks|soaking|soaked)\s+up\b/g, 'absorb'],
  [/\b(?:give|gives|giving|gave|given)\s+(?:off|out)\b/g, 'emit'],
  [/\b(?:let|lets|letting)\s+out\b/g, 'emit'],
  [/\b(?:wipe|wipes|wiping|wiped)\s+out\b/g, 'destroy'],
  [/\b(?:lead|leads|leading|led)\s+to\b/g, 'cause'],
  [/\b(?:result|results|resulting|resulted)\s+in\b/g, 'cause'],
  [/\b(?:bring|brings|bringing|brought)\s+about\b/g, 'cause'],
  [/\b(?:carry|carries|carrying|carried)\s+out\b/g, 'perform'],
  [/\b(?:cut|cuts|cutting)\s+down(?:\s+on)?\b/g, 'reduce'],
  [/\b(?:build|builds|building|built)\s+up\b/g, 'accumulate'],
  [/\b(?:use|uses|using|used)\s+up\b/g, 'consume'],
  [/\b(?:run|runs|running|ran)\s+out(?:\s+of)?\b/g, 'deplete'],
  [/\b(?:put|puts|putting)\s+off\b/g, 'delay'],
  [/\b(?:turn|turns|turning|turned)\s+into\b/g, 'convert'],
  [/\b(?:change|changes|changing|changed)\s+into\b/g, 'convert'],
  [/\b(?:made|make|makes)\s+up\s+of\b/g, 'contain'],
  [/\b(?:consist|consists|consisting|consisted)\s+of\b/g, 'contain'],
  [/\b(?:take|takes|taking|took|taken)\s+place\b/g, 'happen'],
  [/\bout\s+of\s+work\b/g, 'unemployed'],
  [/\bright\s+to\s+vote\b/g, 'suffrage'],
  [/\b(?:pay|pays|paying|paid)\s+back\b/g, 'repay'],
  [/\b(?:look|looks|looking|looked)\s+after\b/g, 'protect'],
  [/\b(?:fight|fights|fighting|fought)\s+back\b/g, 'resist'],
  [/\b(?:step|steps|stepping|stepped)\s+down\b/g, 'resign'],
  [/\b(?:give|gives|giving|gave|given)\s+up\b/g, 'surrender'],
  [/\b(?:take|takes|taking|took|taken)\s+over\b/g, 'seize'],
  [/\b(?:die|dies|dying|died)\s+out\b/g, 'extinct'],
  [/\b(?:pass|passes|passing|passed)\s+on\b/g, 'transfer'],
  [/\b(?:short|lack)\s+of\b/g, 'lack'],
  [/\btoo\s+(?:much|many)\b/g, 'excess'],
  [/\btoo\s+(?:little|few)\b/g, 'lack'],
  [/\b(?:a\s+lot\s+of|lots\s+of|plenty\s+of)\b/g, 'many'],
  [/\b(?:a\s+bit|a\s+little)\b/g, 'slightly'],
  [/\bno\s+longer\b/g, 'not'],
  [/\b(?:in\s+order\s+to)\b/g, 'to'],
  [/\b(?:as\s+a\s+result\s+of|because\s+of|due\s+to)\b/g, 'from'],
  [/\b(?:stay|stays|staying|stayed)\s+the\s+same\b/g, 'constant'],
  [/\b(?:find|finds|finding|found)\s+out\b/g, 'discover'],
  [/\b(?:work|works|working|worked)\s+out\b/g, 'calculate'],
  [/\b(?:bring|brings|bringing|brought)\s+in\b/g, 'introduce'],
  [/\b(?:kick|kicks|kicking|kicked)\s+out\b/g, 'expel'],
  [/\b(?:throw|throws|throwing|threw|thrown)\s+out\b/g, 'expel'],
  [/\b(?:fall|falls|falling|fell|fallen)\s+apart\b/g, 'collapse'],
  [/\b(?:come|comes|coming|came)\s+together\b/g, 'combine'],
  [/\b(?:spread|spreads|spreading)\s+out\b/g, 'disperse'],
  [/\b(?:keep|keeps|keeping|kept)\s+track\s+of\b/g, 'monitor'],
  [/\b(?:get|gets|getting|got)\s+bigger\b/g, 'expand'],
  [/\b(?:get|gets|getting|got)\s+smaller\b/g, 'shrink'],
  [/\b(?:get|gets|getting|got)\s+better\b/g, 'improve'],
  [/\b(?:get|gets|getting|got)\s+worse\b/g, 'worsen'],
  [/\b(?:at\s+the\s+same\s+time)\b/g, 'simultaneous'],
  [/\b(?:all\s+the\s+time)\b/g, 'always'],
];

// Bidirectional synonym groups (stored as Set<number> per word stem to prevent false transitive chains)
const RAW_SYNONYM_GROUPS: string[][] = [
  // Change / direction
  ['increase', 'rise', 'rose', 'risen', 'grow', 'grew', 'grown', 'growth', 'surge', 'climb', 'soar', 'expand', 'boost', 'escalate', 'jump', 'elevate', 'raise', 'higher', 'upward', 'multiply', 'gain', 'swell', 'spike'],
  ['decrease', 'fall', 'fell', 'fallen', 'drop', 'decline', 'reduce', 'reduction', 'lower', 'shrink', 'shrank', 'shrunk', 'plunge', 'dip', 'lessen', 'diminish', 'contract', 'dwindle', 'cut', 'downward', 'slump', 'lose', 'loss'],
  ['change', 'alter', 'modify', 'shift', 'vary', 'transform', 'adjust', 'adapt', 'revise'],
  ['convert', 'transform', 'turn', 'translate', 'switch'],
  ['constant', 'steady', 'stable', 'unchanged', 'fixed', 'uniform', 'consistent', 'regular'],
  ['unstable', 'volatile', 'unsteady', 'erratic', 'fluctuate', 'inconsistent'],
  ['improve', 'enhance', 'better', 'upgrade', 'boost', 'strengthen', 'advance', 'refine', 'progress'],
  ['worsen', 'deteriorate', 'decline', 'weaken', 'degrade', 'exacerbate', 'aggravate'],
  ['accumulate', 'gather', 'collect', 'amass', 'pile', 'store'],
  ['deplete', 'exhaust', 'drain', 'empty', 'consume'],
  // Size / amount / degree / speed / quality
  ['big', 'large', 'huge', 'massive', 'enormous', 'giant', 'gigantic', 'vast', 'immense', 'substantial', 'considerable', 'major', 'significant', 'great'],
  ['small', 'tiny', 'little', 'minor', 'minute', 'minimal', 'slight', 'slightest', 'petite', 'microscopic', 'compact', 'negligible'],
  ['many', 'numerous', 'several', 'multiple', 'countless', 'abundant', 'plentiful', 'frequent', 'much'],
  ['few', 'scarce', 'rare', 'limited', 'sparse', 'insufficient'],
  ['excess', 'surplus', 'extra', 'abundant', 'overflow', 'excessive', 'overabundance'],
  ['lack', 'shortage', 'scarcity', 'deficit', 'deficiency', 'dearth', 'insufficient'],
  ['slightly', 'somewhat', 'moderately', 'mildly', 'partly', 'partially'],
  ['fast', 'quick', 'rapid', 'swift', 'speedy', 'brisk', 'prompt', 'immediate', 'instant', 'sudden'],
  ['slow', 'gradual', 'sluggish', 'steady', 'delayed'],
  ['accelerate', 'quicken', 'hasten', 'expedite', 'faster'],
  ['decelerate', 'slow', 'brake', 'slower', 'retard'],
  ['strong', 'powerful', 'potent', 'intense', 'fierce', 'forceful', 'robust', 'sturdy', 'tough', 'severe', 'harsh', 'strict'],
  ['weak', 'feeble', 'fragile', 'frail', 'mild', 'gentle', 'faint', 'delicate', 'soft', 'lenient'],
  ['important', 'crucial', 'vital', 'essential', 'key', 'critical', 'significant', 'major', 'main', 'primary', 'central', 'fundamental', 'necessary', 'core'],
  ['accurate', 'precise', 'exact', 'correct', 'right', 'true', 'valid', 'reliable'],
  ['wrong', 'incorrect', 'inaccurate', 'false', 'invalid', 'faulty', 'flawed', 'erroneous', 'mistaken'],
  ['easy', 'simple', 'basic', 'straightforward', 'effortless'],
  ['hard', 'difficult', 'tough', 'complex', 'complicated', 'challenging', 'demanding', 'arduous'],
  ['same', 'identical', 'equal', 'equivalent', 'alike', 'matching', 'similar'],
  ['similar', 'alike', 'comparable', 'resemble', 'related', 'analogous', 'equivalent'],
  ['different', 'distinct', 'diverse', 'varied', 'separate', 'unlike', 'contrasting', 'unique'],
  ['good', 'positive', 'beneficial', 'favorable', 'helpful', 'useful', 'effective', 'advantageous', 'successful'],
  ['bad', 'negative', 'harmful', 'damaging', 'detrimental', 'poor', 'unfavorable', 'adverse', 'destructive', 'toxic'],
  ['new', 'modern', 'recent', 'novel', 'fresh', 'latest', 'contemporary', 'current'],
  ['old', 'ancient', 'early', 'previous', 'former', 'prior', 'past', 'outdated', 'traditional', 'historic'],
  ['complete', 'total', 'full', 'entire', 'whole', 'thorough', 'overall', 'absolute'],
  ['partial', 'incomplete', 'partly', 'limited', 'semi', 'selective'],
  ['permanent', 'lasting', 'enduring', 'forever', 'irreversible', 'perpetual'],
  ['temporary', 'brief', 'short', 'fleeting', 'momentary', 'provisional', 'reversible'],
  ['common', 'frequent', 'widespread', 'prevalent', 'typical', 'ordinary', 'standard', 'normal', 'usual'],
  ['rare', 'uncommon', 'unusual', 'scarce', 'infrequent', 'exceptional'],
  ['high', 'tall', 'elevated', 'steep', 'extreme', 'intense', 'great'],
  ['low', 'shallow', 'minimal', 'modest', 'cheap', 'poor'],
  ['expensive', 'costly', 'pricey', 'dear'],
  ['cheap', 'inexpensive', 'affordable', 'low'],
  ['rich', 'wealthy', 'affluent', 'prosperous', 'well-off'],
  ['poor', 'impoverished', 'needy', 'destitute', 'broke', 'poverty', 'bankrupt'],
  ['happy', 'glad', 'pleased', 'delighted', 'content', 'joyful', 'cheerful'],
  ['angry', 'furious', 'mad', 'outraged', 'resentful', 'bitter', 'enraged', 'hostile', 'upset'],
  ['afraid', 'scared', 'fearful', 'terrified', 'anxious', 'frightened', 'fear', 'panic', 'worried'],
  ['safe', 'secure', 'protected', 'harmless'],
  ['dangerous', 'risky', 'hazardous', 'unsafe', 'perilous', 'harmful', 'deadly', 'fatal'],
  // Causation / actions
  ['cause', 'trigger', 'spark', 'provoke', 'produce', 'generate', 'create', 'induce', 'prompt', 'initiate', 'lead', 'led'],
  ['effect', 'result', 'outcome', 'consequence', 'impact', 'aftermath'],
  ['start', 'begin', 'began', 'begun', 'commence', 'initiate', 'launch', 'originate', 'open', 'outbreak'],
  ['stop', 'halt', 'cease', 'end', 'finish', 'terminate', 'prevent', 'block', 'quell', 'pause', 'quit', 'conclude', 'over'],
  ['prevent', 'stop', 'block', 'hinder', 'inhibit', 'deter', 'avoid', 'impede', 'obstruct', 'forbid', 'prohibit', 'restrict', 'suppress'],
  ['allow', 'permit', 'enable', 'let', 'authorize', 'approve', 'grant', 'consent'],
  ['ban', 'prohibit', 'forbid', 'forbade', 'forbidden', 'outlaw', 'abolish', 'bar', 'restrict', 'illegal'],
  ['abolish', 'end', 'eliminate', 'repeal', 'remove', 'cancel', 'scrap', 'ban', 'dissolve', 'terminate'],
  ['create', 'make', 'made', 'form', 'establish', 'found', 'founded', 'build', 'built', 'construct', 'develop', 'produce', 'generate', 'invent', 'design', 'introduce'],
  ['destroy', 'ruin', 'demolish', 'wreck', 'devastate', 'annihilate', 'shatter', 'crush', 'eliminate', 'damage', 'collapse'],
  ['remove', 'delete', 'eliminate', 'extract', 'strip', 'clear', 'discard', 'expel', 'drop', 'omit'],
  ['add', 'include', 'insert', 'append', 'attach', 'contribute', 'supply'],
  ['combine', 'merge', 'join', 'unite', 'blend', 'mix', 'fuse', 'integrate', 'link', 'connect', 'bond'],
  ['divide', 'split', 'separate', 'break', 'broke', 'broken', 'partition', 'cleave', 'detach', 'disconnect', 'fragment'],
  ['move', 'transfer', 'transport', 'shift', 'travel', 'carry', 'migrate', 'flow', 'pass', 'transmit', 'convey'],
  ['hold', 'keep', 'kept', 'retain', 'store', 'contain', 'preserve', 'maintain', 'carry'],
  ['protect', 'defend', 'guard', 'shield', 'safeguard', 'preserve', 'shelter', 'save'],
  ['attack', 'assault', 'strike', 'invade', 'raid', 'offensive', 'ambush', 'bombard'],
  ['help', 'assist', 'aid', 'support', 'back', 'encourage', 'promote', 'facilitate', 'relief'],
  ['oppose', 'resist', 'reject', 'protest', 'object', 'refuse', 'defy', 'challenge', 'condemn', 'criticize'],
  ['agree', 'accept', 'approve', 'consent', 'support', 'endorse', 'ratify', 'comply', 'cooperate'],
  ['force', 'compel', 'coerce', 'pressure', 'push', 'impose', 'require', 'mandate', 'obligate'],
  ['choose', 'select', 'pick', 'elect', 'decide', 'opt'],
  ['show', 'demonstrate', 'display', 'reveal', 'indicate', 'illustrate', 'prove', 'exhibit', 'expose', 'represent'],
  ['hide', 'conceal', 'cover', 'mask', 'suppress', 'disguise', 'obscure'],
  ['find', 'discover', 'locate', 'detect', 'identify', 'spot', 'uncover', 'observe', 'notice'],
  ['control', 'manage', 'regulate', 'govern', 'rule', 'direct', 'command', 'oversee', 'dominate', 'supervise', 'monitor'],
  ['perform', 'execute', 'conduct', 'run', 'operate', 'complete', 'achieve', 'accomplish', 'fulfill'],
  ['need', 'require', 'demand', 'depend', 'rely', 'want'],
  ['use', 'utilize', 'employ', 'apply', 'operate', 'exploit', 'consume'],
  ['give', 'gave', 'given', 'provide', 'supply', 'offer', 'grant', 'deliver', 'donate', 'distribute', 'issue'],
  ['get', 'got', 'obtain', 'gain', 'acquire', 'receive', 'earn', 'collect', 'take', 'took', 'taken', 'capture'],
  ['send', 'sent', 'transmit', 'deliver', 'dispatch', 'emit', 'broadcast', 'export'],
  ['explain', 'describe', 'clarify', 'define', 'detail', 'outline', 'justify', 'account'],
  ['tell', 'told', 'inform', 'notify', 'state', 'say', 'said', 'claim', 'declare', 'announce', 'report'],
  ['ask', 'request', 'demand', 'inquire', 'question'],
  ['limit', 'restrict', 'cap', 'confine', 'curb', 'constrain', 'control', 'reduce', 'bound'],
  ['fail', 'collapse', 'crash', 'crumble', 'breakdown', 'unsuccessful', 'defeat'],
  ['succeed', 'win', 'won', 'victory', 'triumph', 'prevail', 'achieve', 'prosper'],
  ['delay', 'postpone', 'defer', 'stall', 'slow'],
  ['replace', 'substitute', 'swap', 'exchange', 'succeed', 'supplant'],
  ['copy', 'duplicate', 'replicate', 'reproduce', 'clone', 'mirror'],
  ['happen', 'occur', 'arise', 'arose', 'emerge', 'transpire'],
  ['leave', 'left', 'depart', 'exit', 'withdraw', 'withdrew', 'abandon', 'flee', 'fled', 'retreat', 'quit', 'resign'],
  ['enter', 'join', 'arrive', 'penetrate', 'invade', 'access'],
  ['stay', 'remain', 'keep', 'kept', 'continue', 'persist', 'last'],
  ['live', 'survive', 'exist', 'reside', 'inhabit', 'dwell'],
  ['die', 'died', 'perish', 'expire', 'death', 'kill', 'killed', 'fatal', 'extinct'],
  ['kill', 'murder', 'execute', 'slay', 'assassinate', 'slaughter', 'destroy', 'eliminate'],
  ['harm', 'hurt', 'injure', 'damage', 'wound', 'impair'],
  ['fix', 'repair', 'mend', 'restore', 'solve', 'resolve', 'correct', 'heal', 'recover'],
  ['measure', 'calculate', 'compute', 'quantify', 'estimate', 'gauge', 'assess', 'evaluate', 'test'],
  // History / politics / economics / society
  ['people', 'citizen', 'public', 'population', 'resident', 'inhabitant', 'civilian', 'folk', 'mass', 'worker', 'individual', 'human', 'society'],
  ['leader', 'ruler', 'head', 'chief', 'president', 'chancellor', 'monarch', 'king', 'queen', 'emperor', 'dictator', 'premier', 'commander', 'authority'],
  ['government', 'regime', 'administration', 'state', 'authority', 'leadership', 'cabinet', 'parliament', 'council'],
  ['parliament', 'legislature', 'congress', 'assembly', 'reichstag', 'senate'],
  ['law', 'rule', 'regulation', 'statute', 'act', 'decree', 'legislation', 'policy', 'order', 'code'],
  ['treaty', 'agreement', 'pact', 'accord', 'deal', 'settlement', 'contract', 'alliance'],
  ['alliance', 'coalition', 'pact', 'union', 'league', 'bloc', 'partnership', 'axis', 'entente'],
  ['enemy', 'opponent', 'rival', 'foe', 'adversary', 'opposition', 'hostile'],
  ['ally', 'partner', 'supporter', 'friend', 'backer'],
  ['army', 'military', 'troop', 'soldier', 'force', 'armed', 'militia', 'infantry', 'warrior'],
  ['war', 'conflict', 'battle', 'fight', 'fighting', 'combat', 'warfare', 'clash', 'hostility', 'struggle'],
  ['peace', 'truce', 'armistice', 'ceasefire', 'harmony', 'calm', 'stability'],
  ['rebellion', 'revolt', 'uprising', 'revolution', 'mutiny', 'insurrection', 'riot', 'coup', 'putsch'],
  ['protest', 'demonstration', 'rally', 'march', 'strike', 'boycott', 'unrest', 'opposition'],
  ['freedom', 'liberty', 'independence', 'autonomy', 'sovereignty', 'emancipation'],
  ['suffrage', 'vote', 'voting', 'franchise', 'ballot', 'election'],
  ['dictatorship', 'autocracy', 'tyranny', 'totalitarian', 'authoritarian', 'despotism'],
  ['tax', 'tariff', 'duty', 'levy', 'tribute', 'fee'],
  ['money', 'currency', 'cash', 'fund', 'wealth', 'capital', 'finance', 'income', 'revenue'],
  ['debt', 'loan', 'credit', 'borrow', 'owe', 'deficit', 'liability', 'reparation'],
  ['repay', 'pay', 'compensate', 'refund', 'reimburse', 'settle'],
  ['unemployed', 'jobless', 'unemployment', 'redundant', 'workless', 'idle'],
  ['job', 'work', 'employment', 'labor', 'occupation', 'role', 'task', 'profession'],
  ['salary', 'wage', 'pay', 'income', 'earning'],
  ['price', 'cost', 'rate', 'value', 'worth', 'charge'],
  ['trade', 'commerce', 'exchange', 'business', 'market', 'barter', 'export', 'import'],
  ['land', 'territory', 'region', 'area', 'zone', 'province', 'colony', 'ground', 'soil', 'estate'],
  ['border', 'frontier', 'boundary', 'edge', 'margin'],
  ['country', 'nation', 'state', 'kingdom', 'empire', 'republic', 'homeland'],
  ['city', 'town', 'urban', 'metropolis', 'capital', 'settlement'],
  ['farm', 'agriculture', 'crop', 'harvest', 'peasant', 'rural'],
  ['factory', 'industry', 'industrial', 'plant', 'mill', 'manufacturing'],
  ['punish', 'penalize', 'penalty', 'sanction', 'fine', 'sentence', 'imprison', 'jail', 'arrest', 'discipline'],
  ['prison', 'jail', 'detention', 'captivity', 'camp', 'custody'],
  ['surrender', 'capitulate', 'yield', 'submit', 'concede'],
  ['seize', 'capture', 'conquer', 'occupy', 'annex', 'takeover', 'grab', 'confiscate'],
  ['expel', 'exile', 'deport', 'banish', 'evict', 'oust', 'remove'],
  ['resign', 'quit', 'abdicate', 'retire', 'leave'],
  ['propaganda', 'indoctrination', 'persuasion', 'publicity', 'campaign'],
  ['blame', 'fault', 'accuse', 'scapegoat', 'guilt', 'responsible'],
  ['belief', 'idea', 'ideology', 'view', 'opinion', 'faith', 'religion', 'doctrine', 'principle', 'value'],
  ['class', 'rank', 'status', 'tier', 'stratum', 'group', 'category'],
  ['problem', 'issue', 'crisis', 'difficulty', 'trouble', 'challenge', 'flaw', 'weakness', 'obstacle', 'threat'],
  ['solution', 'answer', 'remedy', 'fix', 'resolution', 'measure'],
  ['advantage', 'benefit', 'pro', 'strength', 'merit', 'plus', 'gain'],
  ['disadvantage', 'drawback', 'con', 'weakness', 'flaw', 'limitation', 'downside', 'cost', 'minus', 'risk'],
  ['reason', 'cause', 'motive', 'purpose', 'factor', 'aim', 'goal', 'objective', 'target', 'intention'],
  ['goal', 'aim', 'objective', 'target', 'purpose', 'ambition', 'mission'],
  // Science / geography / CS
  ['absorb', 'uptake', 'soak', 'assimilate', 'ingest', 'intake', 'trap', 'capture'],
  ['emit', 'release', 'give', 'discharge', 'radiate', 'produce', 'secrete', 'excrete', 'output', 'expel', 'eject'],
  ['decompose', 'decay', 'rot', 'digest', 'dissolve', 'degrade', 'disintegrate', 'split'],
  ['dissolve', 'melt', 'soluble', 'mix', 'disperse'],
  ['evaporate', 'vaporize', 'boil', 'steam'],
  ['freeze', 'solidify', 'harden', 'froze', 'frozen'],
  ['heat', 'warm', 'warmth', 'thermal', 'hot', 'temperature'],
  ['cold', 'cool', 'chill', 'chilly', 'icy', 'freezing'],
  ['burn', 'combust', 'combustion', 'ignite', 'fire', 'flame'],
  ['light', 'bright', 'illuminate', 'luminous', 'radiant', 'sunlight'],
  ['dark', 'dim', 'shadow', 'opaque'],
  ['wet', 'moist', 'damp', 'humid', 'water', 'liquid', 'fluid'],
  ['dry', 'arid', 'parched', 'drought', 'dehydrated'],
  ['disperse', 'scatter', 'spread', 'diffuse', 'distribute', 'radiate'],
  ['attract', 'pull', 'draw', 'drew', 'drawn', 'bond'],
  ['repel', 'push', 'deflect', 'reject'],
  ['collide', 'crash', 'hit', 'impact', 'strike', 'bump'],
  ['vibrate', 'oscillate', 'shake', 'tremble', 'pulse'],
  ['bend', 'bent', 'curve', 'refract', 'deflect', 'flex'],
  ['bounce', 'reflect', 'rebound'],
  ['filter', 'screen', 'sieve', 'strain', 'purify', 'separate'],
  ['contain', 'hold', 'include', 'comprise', 'enclose', 'house', 'store', 'consist'],
  ['surround', 'enclose', 'encircle', 'border', 'wrap', 'coat', 'cover'],
  ['outer', 'outside', 'external', 'exterior', 'surface'],
  ['inner', 'inside', 'internal', 'interior', 'core', 'central'],
  ['thick', 'dense', 'heavy', 'solid', 'concentrated'],
  ['thin', 'narrow', 'fine', 'slim', 'sparse', 'dilute'],
  ['wide', 'broad', 'thick', 'expansive'],
  ['long', 'lengthy', 'extended', 'prolonged', 'distant', 'far'],
  ['short', 'brief', 'concise', 'close', 'near', 'nearby'],
  ['flat', 'level', 'even', 'smooth', 'horizontal', 'plain'],
  ['rough', 'uneven', 'coarse', 'jagged', 'bumpy', 'harsh'],
  ['poison', 'toxic', 'toxin', 'venom', 'harmful', 'pollutant'],
  ['disease', 'illness', 'sickness', 'infection', 'disorder', 'condition', 'plague'],
  ['germ', 'pathogen', 'microbe', 'bacterium', 'bacteria', 'virus', 'microorganism'],
  ['plant', 'vegetation', 'flora', 'crop', 'tree', 'herb'],
  ['animal', 'fauna', 'creature', 'organism', 'wildlife', 'species', 'beast'],
  ['body', 'organism', 'structure', 'mass', 'object'],
  ['data', 'information', 'record', 'input', 'fact', 'statistic', 'figure', 'value'],
  ['program', 'software', 'code', 'app', 'application', 'script', 'algorithm', 'instruction'],
  ['store', 'save', 'keep', 'memory', 'record', 'cache', 'archive', 'retain'],
  ['error', 'bug', 'fault', 'mistake', 'defect', 'failure', 'glitch', 'flaw'],
  ['check', 'verify', 'validate', 'test', 'inspect', 'examine', 'monitor', 'scan', 'audit'],
  ['encrypt', 'encode', 'scramble', 'cipher', 'secure', 'protect'],
  ['compress', 'shrink', 'compact', 'squeeze', 'pack', 'zip', 'reduce'],
  ['connect', 'link', 'attach', 'bind', 'join', 'pair', 'network', 'interface'],
  ['route', 'path', 'pathway', 'track', 'channel', 'way', 'course', 'direction'],
  // Time / logic
  ['before', 'prior', 'earlier', 'previous', 'preceding', 'until'],
  ['after', 'following', 'subsequent', 'later', 'next', 'post', 'then'],
  ['during', 'while', 'throughout', 'amid', 'within'],
  ['always', 'constantly', 'continually', 'forever', 'permanently', 'perpetually'],
  ['sometimes', 'occasionally', 'periodically', 'sporadically'],
  ['simultaneous', 'concurrent', 'parallel', 'together'],
  ['random', 'chance', 'arbitrary', 'unpredictable', 'spontaneous'],
  ['certain', 'sure', 'definite', 'guaranteed', 'inevitable', 'positive'],
  ['likely', 'probable', 'expected', 'possible', 'potential'],
  ['unlikely', 'improbable', 'doubtful', 'uncertain', 'remote'],
  ['free', 'independent', 'unrestricted', 'open', 'unpaid', 'loose'],
  ['equal', 'even', 'balanced', 'same', 'equivalent', 'uniform', 'identical', 'fair'],
  ['unequal', 'uneven', 'unbalanced', 'unfair', 'unjust', 'biased', 'disparate'],
  ['fair', 'just', 'equal', 'impartial', 'neutral', 'unbiased', 'equitable'],
  ['secret', 'hidden', 'covert', 'private', 'confidential', 'classified', 'underground'],
  ['public', 'open', 'visible', 'official', 'shared', 'civic'],
];

// Antonyms & high-risk study confusables that must NEVER fuzzy-match each other
const RAW_CONFUSABLE_GROUPS: string[][] = [
  ['inflation', 'deflation', 'stagflation', 'hyperinflation'],
  ['import', 'export'],
  ['immigrate', 'emigrate', 'immigration', 'emigration'],
  ['affect', 'effect'],
  ['mitosis', 'meiosis'],
  ['anode', 'cathode'],
  ['cation', 'anion'],
  ['aerobic', 'anaerobic'],
  ['autotroph', 'heterotroph'],
  ['endothermic', 'exothermic'],
  ['endergonic', 'exergonic'],
  ['osmosis', 'diffusion'],
  ['proton', 'neutron', 'electron', 'photon'],
  ['alkane', 'alkene', 'alkyne'],
  ['isomer', 'isotope', 'ion'],
  ['genotype', 'phenotype'],
  ['xylem', 'phloem'],
  ['artery', 'vein', 'capillary'],
  ['acid', 'base', 'alkali'],
  ['convex', 'concave'],
  ['series', 'parallel'],
  ['static', 'kinetic', 'dynamic'],
  ['fission', 'fusion'],
  ['weather', 'climate'],
  ['erosion', 'deposition', 'weathering'],
  ['latitude', 'longitude'],
  ['north', 'south', 'east', 'west'],
  ['left', 'right'],
  ['urban', 'rural'],
  ['supply', 'demand'],
  ['monopoly', 'oligopoly'],
  ['fiscal', 'monetary'],
  ['capitalism', 'communism', 'socialism', 'fascism'],
  ['democracy', 'dictatorship'],
  ['syntax', 'semantics'],
  ['compiler', 'interpreter', 'assembler'],
  ['lossy', 'lossless'],
  ['ram', 'rom'],
  ['lan', 'wan'],
  ['http', 'https'],
  ['tcp', 'udp'],
  ['simile', 'metaphor'],
  ['recession', 'recovery'],
  ['recession', 'boom'],
  ['recession', 'expansion'],
  ['increase', 'decrease'],
  ['rise', 'fall'],
  ['plus', 'minus'],
  ['add', 'subtract'],
  ['multiply', 'divide'],
  ['true', 'false'],
  ['yes', 'no'],
  ['all', 'none'],
  ['always', 'never', 'rarely'],
  ['more', 'less'],
  ['before', 'after'],
  ['inside', 'outside'],
  ['inner', 'outer'],
  ['input', 'output'],
  ['read', 'write'],
  ['send', 'receive'],
  ['buy', 'sell'],
  ['producer', 'consumer'],
  ['predator', 'prey'],
  ['dominant', 'recessive'],
  ['haploid', 'diploid'],
  ['prokaryote', 'eukaryote', 'prokaryotic', 'eukaryotic'],
  ['transcription', 'translation', 'replication'],
  ['speed', 'velocity'],
  ['mass', 'weight'],
  ['scalar', 'vector'],
  ['distance', 'displacement'],
  ['propaganda', 'censorship'],
  ['oxidation', 'reduction'],
  ['oxidize', 'reduce'],
  ['evaporation', 'condensation'],
  ['melting', 'freezing'],
  ['absorb', 'emit', 'reflect'],
  ['attract', 'repel'],
  ['encrypt', 'decrypt'],
  ['encode', 'decode'],
  ['compress', 'decompress'],
  ['conductor', 'insulator'],
  ['soluble', 'insoluble'],
  ['biotic', 'abiotic'],
  ['organic', 'inorganic'],
  ['homologous', 'analogous'],
  ['homozygous', 'heterozygous'],
  ['intracellular', 'extracellular'],
  ['hypertonic', 'hypotonic', 'isotonic'],
  ['hyperglycemia', 'hypoglycemia'],
  ['sympathetic', 'parasympathetic'],
  ['monomer', 'polymer'],
  ['saturated', 'unsaturated'],
  ['renewable', 'nonrenewable'],
  ['direct', 'indirect'],
  ['active', 'passive', 'inactive'],
  ['internal', 'external'],
  ['private', 'public'],
  ['excess', 'lack'],
  ['excess', 'shortage'],
  ['excess', 'deficit'],
  ['surplus', 'deficit'],
  ['profit', 'loss'],
  ['debit', 'credit'],
  ['allow', 'ban'],
  ['allow', 'forbid'],
  ['allow', 'prohibit'],
  ['permit', 'ban'],
  ['permit', 'forbid'],
  ['permit', 'prohibit'],
  ['accept', 'reject'],
  ['agree', 'disagree'],
  ['agree', 'oppose'],
  ['create', 'destroy'],
  ['start', 'stop'],
  ['start', 'end'],
  ['begin', 'stop'],
  ['begin', 'end'],
  ['win', 'lose'],
  ['success', 'failure'],
  ['strong', 'weak'],
  ['high', 'low'],
  ['fast', 'slow'],
  ['big', 'small'],
  ['hot', 'cold'],
  ['wet', 'dry'],
  ['long', 'short'],
  ['thick', 'thin'],
  ['wide', 'narrow'],
  ['rich', 'poor'],
  ['safe', 'dangerous'],
  ['legal', 'illegal'],
  ['valid', 'invalid'],
  ['stable', 'unstable'],
  ['volatile', 'nonvolatile'],
  ['synchronous', 'asynchronous'],
  ['anterior', 'posterior'],
  ['dorsal', 'ventral'],
  ['superior', 'inferior'],
  ['proximal', 'distal'],
  ['concave', 'convex'],
  ['reflection', 'refraction', 'diffraction'],
  ['longitude', 'latitude'],
  ['stalactite', 'stalagmite'],
  ['herbivore', 'carnivore', 'omnivore'],
  ['verdict', 'sentence'],
  ['plaintiff', 'defendant'],
  ['debtor', 'creditor'],
  ['employer', 'employee'],
  ['primary', 'secondary', 'tertiary'],
  ['senate', 'house'],
  ['allies', 'axis'],
];

const OPPOSING_PREFIX_PAIRS: Array<[string, string]> = [
  ['in', 'de'], ['in', 'ex'], ['en', 'ex'], ['en', 'de'], ['endo', 'exo'],
  ['an', 'cat'], ['hyper', 'hypo'], ['macro', 'micro'], ['mono', 'poly'],
  ['bi', 'tri'], ['uni', 'multi'], ['pre', 'post'], ['sub', 'super'],
  ['over', 'under'], ['pro', 'anti'], ['inter', 'intra'], ['cis', 'trans'],
  ['auto', 'hetero'], ['homo', 'hetero'], ['im', 'em'], ['up', 'down'],
  ['extra', 'intra'], ['iso', 'hypo'], ['iso', 'hyper'],
];

const NEGATIVE_PREFIXES = ['anti', 'non', 'dis', 'mis', 'un', 'in', 'im', 'ir', 'il', 'an', 'a'];

const COMMON_SHARED_PREFIXES = new Set([
  'photo', 'micro', 'macro', 'inter', 'intra', 'super', 'hyper', 'hypo', 'under',
  'over', 'trans', 'hydro', 'elect', 'therm', 'multi', 'count', 'anti', 'auto',
  'semi', 'mono', 'poly', 'neuro', 'cardi', 'gastr', 'hemo', 'proto', 'pseud',
  'retro', 'strat', 'compo', 'extra', 'ultra', 'infra', 'pseudo', 'counter',
  'electro', 'thermo', 'cardio', 'hetero', 'homo', 'stereo', 'chrono', 'tele',
  'radio', 'geo', 'bio', 'psycho', 'socio', 'eco', 'mega', 'nano', 'kilo',
  'milli', 'centi', 'deci', 'quad', 'penta', 'hexa', 'octa', 'deca',
]);

function normalizeUkSpelling(w: string): string {
  return w
    .replace(/([a-z]{2,})ise([sd]?)$/i, '$1ize$2')
    .replace(/([a-z]{2,})ising$/i, '$1izing')
    .replace(/isation$/i, 'ization')
    .replace(/our$/i, 'or')
    .replace(/ours$/i, 'ors')
    .replace(/([a-z]{3,})re$/i, '$1er')
    .replace(/([a-z]{3,})ence$/i, '$1ense')
    .replace(/lling$/i, 'ling')
    .replace(/lled$/i, 'led')
    .replace(/ae/g, 'e')
    .replace(/oe/g, 'e');
}

export function stemToken(raw: string): string {
  let w = normalizeUkSpelling(raw.toLowerCase());
  if (w.length <= 3) return w;

  if (w.endsWith('ies') && w.length > 4) w = `${w.slice(0, -3)}y`;
  else if (w.endsWith('ves') && w.length > 4) w = `${w.slice(0, -3)}f`;
  else if (/(?:ss|ch|sh|x|z)es$/.test(w) && w.length > 4) w = w.slice(0, -2);
  else if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is') && w.length > 3) {
    w = w.slice(0, -1);
  }

  if (w.endsWith('ation') && w.length > 6) w = w.slice(0, -5);
  else if (w.endsWith('tion') && w.length > 5) w = w.slice(0, -4);
  else if (w.endsWith('sion') && w.length > 5) w = w.slice(0, -4);
  else if (w.endsWith('ment') && w.length > 6) w = w.slice(0, -4);
  else if (w.endsWith('ness') && w.length > 6) w = w.slice(0, -4);
  else if (w.endsWith('ity') && w.length > 5) w = w.slice(0, -3);
  else if (w.endsWith('ing') && w.length > 5) w = w.slice(0, -3);
  else if (w.endsWith('ied') && w.length > 4) w = `${w.slice(0, -3)}y`;
  else if (w.endsWith('ed') && w.length > 4) w = w.slice(0, -2);
  else if (w.endsWith('ly') && w.length > 4) w = w.slice(0, -2);
  else if (w.endsWith('er') && w.length > 4) w = w.slice(0, -2);

  // Deduplicate doubled final consonant after suffix strip (e.g. "stopped" -> "stopp" -> "stop")
  if (w.length >= 4 && w[w.length - 1] === w[w.length - 2] && !/[lsfz]/.test(w[w.length - 1])) {
    w = w.slice(0, -1);
  }

  // Strip trailing silent 'e' on longer words so "increase"/"increased"/"increasing" share one stem
  if (w.length >= 5 && w.endsWith('e') && !/[aeiou]e$/.test(w)) {
    w = w.slice(0, -1);
  }
  return w;
}

function addSynonymKey(key: string, gIdx: number, uniqueStems: Set<string>) {
  if (!key) return;
  uniqueStems.add(key);
  let set = SYNONYM_INDEX.get(key);
  if (!set) {
    set = new Set<number>();
    SYNONYM_INDEX.set(key, set);
  }
  set.add(gIdx);
}

// Precompile synonym lookup tables once at module load
const SYNONYM_GROUP_WORDS: string[][] = [];
const SYNONYM_INDEX = new Map<string, Set<number>>();

for (let gIdx = 0; gIdx < RAW_SYNONYM_GROUPS.length; gIdx++) {
  const uniqueStems = new Set<string>();
  for (const rawWord of RAW_SYNONYM_GROUPS[gIdx]) {
    const clean = rawWord.replace(/[^a-z]/g, '');
    if (!clean) continue;
    const stemmed = stemToken(clean);
    addSynonymKey(stemmed, gIdx, uniqueStems);
    // Also index silent-e-stripped 4-letter bases (e.g. "vote" -> "vot", "rise" -> "ris")
    if (stemmed.length === 4 && stemmed.endsWith('e') && !/[aeiou]e$/.test(stemmed)) {
      addSynonymKey(stemmed.slice(0, -1), gIdx, uniqueStems);
    }
  }
  SYNONYM_GROUP_WORDS.push(Array.from(uniqueStems));
}

// Precompile confusable/antonym pair set once at module load (both raw & stemmed keys)
const CONFUSABLE_PAIRS = new Set<string>();
function addConfusablePair(a: string, b: string) {
  if (!a || !b || a === b) return;
  const key = a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
  CONFUSABLE_PAIRS.add(key);
}
for (const group of RAW_CONFUSABLE_GROUPS) {
  for (let i = 0; i < group.length; i++) {
    for (let j = i + 1; j < group.length; j++) {
      const ra = normalizeUkSpelling(group[i].toLowerCase());
      const rb = normalizeUkSpelling(group[j].toLowerCase());
      addConfusablePair(ra, rb);
      addConfusablePair(stemToken(ra), stemToken(rb));
    }
  }
}

function isConfusableOrAntonym(a: string, b: string): boolean {
  if (a === b) return false;
  const key = a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
  return CONFUSABLE_PAIRS.has(key);
}

function hasOpposingPrefix(a: string, b: string): boolean {
  if (a === b) return false;
  const [shortW, longW] = a.length <= b.length ? [a, b] : [b, a];
  // Adding a negative prefix before a shared root (e.g. biotic / abiotic, aerobic / anaerobic, soluble / insoluble)
  if (shortW.length >= 4) {
    for (const pref of NEGATIVE_PREFIXES) {
      if (longW === pref + shortW) return true;
    }
  }
  // Swapping opposing prefixes before the exact same root (e.g. inflation / deflation, import / export)
  for (const [p1, p2] of OPPOSING_PREFIX_PAIRS) {
    if (a.startsWith(p1) && b.startsWith(p2)) {
      const r1 = a.slice(p1.length);
      const r2 = b.slice(p2.length);
      if (r1.length >= 3 && r1 === r2) return true;
    }
    if (a.startsWith(p2) && b.startsWith(p1)) {
      const r1 = a.slice(p2.length);
      const r2 = b.slice(p1.length);
      if (r1.length >= 3 && r1 === r2) return true;
    }
  }
  return false;
}

function collapseDoubles(w: string): string {
  return w.replace(/(.)\1+/g, '$1');
}

function isNumericToken(t: string): boolean {
  return /^\d+(?:\.\d+)?$/.test(t);
}

function formatScaledNumber(numStr: string, multiplier: number): string {
  const val = Number(numStr) * multiplier;
  if (!Number.isFinite(val)) return numStr;
  return String(Math.round(val));
}

export function normalizeForFastCheck(raw: string): string {
  let cleaned = stripInlineRichTags(String(raw || ''))
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\u2018\u2019\u201A\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u2033]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/^\s*[-*•·]+\s+/g, '')
    .replace(/\*\*|__|~~|`/g, '');

  // Expand contractions (including apostrophe-less forms like "dont", "cant")
  for (const [re, replacement] of CONTRACTIONS) {
    cleaned = cleaned.replace(re, replacement);
  }

  // Strip remaining apostrophes & collapse dotted abbreviations (e.g. "u.s.a." -> "usa", "u.k." -> "uk")
  cleaned = cleaned
    .replace(/'/g, '')
    .replace(/\b(?:[a-z]\.){1,}[a-z]\b|\b(?:[a-z]\.){2,}/g, (m) => m.replace(/\./g, ''))
    .replace(/&/g, ' and ')
    .replace(/(?<=\s)\+(?=\s)/g, ' and ')
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/(\d)(?:st|nd|rd|th)\b/gi, '$1')
    .replace(/(\d+(?:\.\d+)?)\s*%/g, '$1 percent')
    .replace(/[^\p{L}\p{N}\s.]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Expand compact and word-scaled magnitudes ("100k", "2m", "2 million", "3.5bn")
  cleaned = cleaned
    .replace(/\b(\d+(?:\.\d+)?)k\b/g, (_, n) => formatScaledNumber(n, 1_000))
    .replace(/\b(\d+(?:\.\d+)?)(?:m|mn|mil)\b/g, (_, n) => formatScaledNumber(n, 1_000_000))
    .replace(/\b(\d+(?:\.\d+)?)(?:b|bn|bil)\b/g, (_, n) => formatScaledNumber(n, 1_000_000_000))
    .replace(/\b(\d+(?:\.\d+)?)\s+thousand\b/g, (_, n) => formatScaledNumber(n, 1_000))
    .replace(/\b(\d+(?:\.\d+)?)\s+million\b/g, (_, n) => formatScaledNumber(n, 1_000_000))
    .replace(/\b(\d+(?:\.\d+)?)\s+billion\b/g, (_, n) => formatScaledNumber(n, 1_000_000_000));

  // Preserve decimal points inside numbers ("3.50" -> "3.5", "3.0" -> "3"), drop all other dots
  cleaned = cleaned
    .replace(/\b(\d+\.\d*?[1-9])0+\b/g, '$1')
    .replace(/\b(\d+)\.0+\b/g, '$1')
    .replace(/(?<!\d)\.|\.(?!\d)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Convert contextual Roman numerals ("world war ii" -> "world war 2", "henry viii" -> "henry 8")
  cleaned = cleaned.replace(
    /\b(war|type|stage|phase|part|chapter|article|king|queen|henry|louis|edward|george|charles|peter|nicholas|pope|kaiser|tsar|czar|group|period|class|grade|level|tier|step|law|amendment|act|section|clause|rule)\s+(xii|xi|x|ix|viii|vii|vi|v|iv|iii|ii|i)\b/g,
    (_, ctx: string, rom: string) => `${ctx} ${ROMAN_MAP[rom] || rom}`
  );

  // Normalize standalone number words to digits
  cleaned = cleaned
    .split(/\s+/)
    .map((w) => NUMBER_WORDS[w] ?? w)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  let prev = '';
  while (cleaned !== prev) {
    prev = cleaned;
    cleaned = cleaned.replace(/^(?:the|a|an)\s+/i, '').trim();
  }
  return cleaned;
}

function expandAbbreviations(norm: string): string {
  return norm
    .split(/\s+/)
    .map((w) => {
      const n = normalizeUkSpelling(w);
      return ABBREV_EQUIV[n] || ABBREV_EQUIV[w] || n;
    })
    .join(' ')
    .trim();
}

function applyRoughPhrases(norm: string): string {
  let out = norm;
  for (const [re, replacement] of ROUGH_PHRASES) {
    out = out.replace(re, replacement);
  }
  return out.replace(/\s+/g, ' ').trim();
}

function extractNumbers(norm: string): string[] {
  return norm.match(/\d+(?:\.\d+)?/g) || [];
}

function numbersExactlyMatch(aNorm: string, bNorm: string): boolean {
  const aNums = extractNumbers(aNorm);
  const bNums = extractNumbers(bNorm);
  if (aNums.length === 0 && bNums.length === 0) return true;
  if (aNums.length !== bNums.length) return false;
  return aNums.every((n, i) => n === bNums[i]);
}

function countNegations(norm: string): number {
  let count = 0;
  for (const w of norm.split(/\s+/)) {
    if (NEGATION_WORDS.has(w)) count += 1;
  }
  return count;
}

function negationParityMatches(aNorm: string, bNorm: string): boolean {
  return (countNegations(aNorm) % 2) === (countNegations(bNorm) % 2);
}

function extractDateSig(raw: string): { year?: string; month?: string; day?: string } | null {
  const s = String(raw || '').toLowerCase();
  const yearM = s.match(/\b(1\d{3}|20\d{2})\b/);
  if (!yearM) return null;
  const year = yearM[1];
  let month: string | undefined;
  for (const [k, num] of Object.entries(MONTHS)) {
    if (new RegExp(`\\b${k}\\b`, 'i').test(s)) {
      month = num;
      break;
    }
  }
  const dayM = s.match(/\b([0-2]?\d|3[01])(?:st|nd|rd|th)?\b/);
  const day = dayM && dayM[1] !== year ? dayM[1].padStart(2, '0') : undefined;
  return { year, month, day };
}

/**
 * Optimal String Alignment (Damerau-Levenshtein) distance:
 * adjacent letter transpositions ("weiamr" <-> "weimar", "parlaiment" <-> "parliament")
 * cost 1 edit instead of 2.
 */
function damerauLevenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 3) return 99;
  if (m === 0) return n;
  if (n === 0) return m;

  const d: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) d[i][0] = i;
  for (let j = 0; j <= n; j++) d[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, d[i - 2][j - 2] + 1);
      }
      d[i][j] = val;
    }
  }
  return d[m][n];
}

interface AnalyzedToken {
  raw: string;
  stem: string;
  isNum: boolean;
}

function tokenizeNormalized(raw: string, useRoughPhrases = false): AnalyzedToken[] {
  let norm = normalizeForFastCheck(raw);
  if (useRoughPhrases) {
    norm = applyRoughPhrases(norm);
  }
  const expanded = expandAbbreviations(norm);
  const out: AnalyzedToken[] = [];
  for (const w of expanded.split(/\s+/)) {
    if (!w || STOP_WORDS.has(w) || NEGATION_WORDS.has(w)) continue;
    const isNum = isNumericToken(w);
    if (!isNum && w.length < 2) continue;
    out.push({
      raw: w,
      stem: isNum ? w : stemToken(w),
      isNum,
    });
  }
  return out;
}

function singleCandidateMatches(studentRaw: string, officialRaw: string): boolean {
  const sNorm = normalizeForFastCheck(studentRaw);
  const oNorm = normalizeForFastCheck(officialRaw);
  if (!sNorm || !oNorm) return false;
  if (sNorm === oNorm) return true;

  // Compare with parenthetical clarifications stripped, e.g. "Rentenmark (new currency)"
  const oNoParenRaw = officialRaw.replace(/\([^)]*\)/g, ' ');
  const oNoParen = normalizeForFastCheck(oNoParenRaw) || oNorm;
  if (sNorm === oNoParen) return true;

  // Extract parenthetical abbreviation e.g. "Adenosine Triphosphate (ATP)"
  const parenMatches = officialRaw.match(/\(([^)]+)\)/g) || [];
  for (const pm of parenMatches) {
    const inner = normalizeForFastCheck(pm.slice(1, -1));
    if (inner && inner === sNorm) return true;
  }

  // Space-collapsed comparison ("co-operation" == "cooperation" == "co operation", "anti-semitism" == "antisemitism")
  if (negationParityMatches(sNorm, oNoParen) && numbersExactlyMatch(sNorm, oNoParen)) {
    const sCompact = sNorm.replace(/\s+/g, '');
    const oCompact = oNoParen.replace(/\s+/g, '');
    if (sCompact.length >= 4 && sCompact === oCompact) return true;
  }

  // Abbreviation-expanded & UK/US-normalized equality
  const sExp = expandAbbreviations(sNorm);
  const oExp = expandAbbreviations(oNoParen);
  if (sExp === oExp) return true;

  // Exact stemmed token sequence equality (with matching negation polarity)
  if (negationParityMatches(sNorm, oNoParen)) {
    const sStems = tokenizeNormalized(studentRaw, false);
    const oStems = tokenizeNormalized(oNoParenRaw, false);
    if (
      sStems.length > 0 &&
      sStems.length === oStems.length &&
      sStems.every((t, i) => t.stem === oStems[i].stem)
    ) {
      return true;
    }
  }

  // Date comparison ("Nov 1918" == "9 November 1918")
  const sDate = extractDateSig(studentRaw);
  const oDate = extractDateSig(officialRaw);
  if (sDate && oDate) {
    if (sDate.year !== oDate.year) return false;
    if (sDate.month && oDate.month && sDate.month !== oDate.month) return false;
    if (sDate.day && oDate.day && sDate.day !== oDate.day) return false;
    if ((sDate.month && sDate.month === oDate.month) || (!sDate.month && !oDate.month)) {
      return true;
    }
  }

  // Small typo tolerance for short/single-term answers (>= 5 chars), guarded against
  // mismatched numbers, negation flips, opposing prefixes, and confusable pairs.
  if (
    oNoParen.length >= 5 &&
    oNoParen.split(' ').length <= 3 &&
    sNorm.split(' ').length <= 3 &&
    negationParityMatches(sNorm, oNoParen) &&
    numbersExactlyMatch(sNorm, oNoParen) &&
    !isConfusableOrAntonym(sNorm, oNoParen) &&
    !hasOpposingPrefix(sNorm, oNoParen)
  ) {
    const maxDist = Math.min(sNorm.length, oNoParen.length) >= 9 ? 2 : 1;
    if (
      damerauLevenshtein(sNorm, oNoParen) <= maxDist ||
      (!isConfusableOrAntonym(sExp, oExp) &&
        !hasOpposingPrefix(sExp, oExp) &&
        damerauLevenshtein(sExp, oExp) <= maxDist)
    ) {
      return true;
    }
    if (
      sNorm.length >= 6 &&
      oNoParen.length >= 6 &&
      collapseDoubles(sNorm) === collapseDoubles(oNoParen)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * 0ms fast deterministic check used before hitting AI (and for strict MCQ matching).
 */
export function fastLocalQuizCheck(studentAnswer: string, officialAnswer: string): boolean {
  const trimmed = String(studentAnswer || '').trim();
  if (!trimmed) return false;
  if (singleCandidateMatches(trimmed, officialAnswer)) return true;

  const parts = officialAnswer
    .split(/\s*(?:;|\/|\bor\b|\s+[-–—]\s+|:\s+)\s*/i)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);
  if (parts.length > 1 && parts.some((p) => singleCandidateMatches(trimmed, p))) {
    return true;
  }
  return false;
}

function sharedPrefixLength(a: string, b: string): number {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a[i] === b[i]) i++;
  return i;
}

function areSynonyms(sStem: string, oStem: string): boolean {
  const sGroups = SYNONYM_INDEX.get(sStem);
  const oGroups = SYNONYM_INDEX.get(oStem);
  if (!sGroups || !oGroups) return false;
  for (const gId of sGroups) {
    if (oGroups.has(gId)) return true;
  }
  return false;
}

function matchesSynonymWithTypo(sStem: string, oStem: string): boolean {
  if (sStem.length < 4) return false;
  const oGroups = SYNONYM_INDEX.get(oStem);
  if (!oGroups) return false;
  for (const gId of oGroups) {
    for (const syn of SYNONYM_GROUP_WORDS[gId]) {
      if (syn.length < 4) continue;
      if (Math.abs(sStem.length - syn.length) > 1) continue;
      if (isConfusableOrAntonym(sStem, syn) || hasOpposingPrefix(sStem, syn)) continue;
      if (damerauLevenshtein(sStem, syn) <= 1) return true;
    }
  }
  return false;
}

function tokensMatch(st: AnalyzedToken, ot: AnalyzedToken): boolean {
  if (st.stem === ot.stem || st.raw === ot.raw) return true;
  if (st.isNum || ot.isNum) return st.raw === ot.raw;

  // Never match known antonyms, confusable study terms, or opposing-prefix pairs
  if (
    isConfusableOrAntonym(st.raw, ot.raw) ||
    isConfusableOrAntonym(st.stem, ot.stem) ||
    hasOpposingPrefix(st.raw, ot.raw) ||
    hasOpposingPrefix(st.stem, ot.stem)
  ) {
    return false;
  }

  // Direct synonym match
  if (areSynonyms(st.stem, ot.stem)) return true;

  // Tightened shared-root prefix match (avoids "photosynthesis" <-> "photograph", "microscope" <-> "microphone")
  const minStem = Math.min(st.stem.length, ot.stem.length);
  if (minStem >= 5) {
    if (st.stem.startsWith(ot.stem) || ot.stem.startsWith(st.stem)) {
      const shorter = st.stem.length <= ot.stem.length ? st.stem : ot.stem;
      if (!COMMON_SHARED_PREFIXES.has(shorter) && shorter.length >= 6) {
        return true;
      }
      if (!COMMON_SHARED_PREFIXES.has(shorter) && shorter.length >= 5 && Math.max(st.stem.length, ot.stem.length) <= shorter.length + 3) {
        return true;
      }
    }
    const prefLen = sharedPrefixLength(st.stem, ot.stem);
    if (prefLen >= 6 && prefLen >= 0.72 * minStem) {
      const pref = st.stem.slice(0, prefLen);
      if (!COMMON_SHARED_PREFIXES.has(pref)) {
        return true;
      }
    }
  }

  // Collapsed double-letter match ("commitee" <-> "committee", "versailes" <-> "versailles", "occurence" <-> "occurrence")
  if (
    (st.raw.length >= 6 && ot.raw.length >= 6 && collapseDoubles(st.raw) === collapseDoubles(ot.raw)) ||
    (st.stem.length >= 6 && ot.stem.length >= 6 && collapseDoubles(st.stem) === collapseDoubles(ot.stem))
  ) {
    return true;
  }

  // Damerau-Levenshtein typo tolerance on stemmed and raw words
  const stemDist = damerauLevenshtein(st.stem, ot.stem);
  const rawDist = damerauLevenshtein(st.raw, ot.raw);
  const maxStem = Math.max(st.stem.length, ot.stem.length);
  const maxRaw = Math.max(st.raw.length, ot.raw.length);
  const minRaw = Math.min(st.raw.length, ot.raw.length);

  if (minStem >= 4 && stemDist <= 1) return true;
  if (minRaw >= 4 && rawDist <= 1) return true;
  if (maxStem >= 8 && minStem >= 6 && stemDist <= 2) return true;
  if (maxRaw >= 8 && minRaw >= 6 && rawDist <= 2) return true;

  // 1-edit typo on a synonym (e.g. "unemployd" for "jobless", "incrased" for "rose")
  if (matchesSynonymWithTypo(st.stem, ot.stem)) return true;

  return false;
}

function checkTokenOverlap(studentAnswer: string, officialCandidate: string): boolean {
  const sNorm = applyRoughPhrases(normalizeForFastCheck(studentAnswer));
  const oNorm = applyRoughPhrases(normalizeForFastCheck(officialCandidate));
  if (!sNorm || !oNorm) return false;

  // Guard against negation flips ("conducts electricity" vs "does not conduct electricity")
  if (!negationParityMatches(sNorm, oNorm)) return false;

  // Space-collapsed rough match (e.g. "anti semitism" vs "antisemitism" after phrase expansion)
  const sCompact = sNorm.replace(/\s+/g, '');
  const oCompact = oNorm.replace(/\s+/g, '');
  if (sCompact.length >= 5 && numbersExactlyMatch(sNorm, oNorm) && sCompact === oCompact) {
    return true;
  }

  const sTokens = tokenizeNormalized(studentAnswer, true);
  const oTokens = tokenizeNormalized(officialCandidate, true);
  if (!sTokens.length || !oTokens.length) return false;

  // Strict numeric check: all official numbers must appear accurately and no conflicting numbers allowed
  const oNums = oTokens.filter((t) => t.isNum).map((t) => t.raw);
  const sNums = sTokens.filter((t) => t.isNum).map((t) => t.raw);
  if (oNums.length > 0 || sNums.length > 0) {
    if (oNums.length > 0 && sNums.length === 0) return false;
    if (sNums.length > 0 && oNums.length === 0) return false;
    const allOfficialPresent = oNums.every((n) => sNums.includes(n));
    const allStudentValid = sNums.every((n) => oNums.includes(n));
    if (!allOfficialPresent || !allStudentValid) return false;
  }

  let matchedOfficial = 0;
  for (const ot of oTokens) {
    if (sTokens.some((st) => tokensMatch(st, ot))) {
      matchedOfficial += 1;
    }
  }

  let matchedStudent = 0;
  for (const st of sTokens) {
    if (oTokens.some((ot) => tokensMatch(st, ot))) {
      matchedStudent += 1;
    }
  }

  const officialCoverage = matchedOfficial / oTokens.length;
  const studentPrecision = matchedStudent / sTokens.length;

  // Handle 1-token & 2-token answers fairly (e.g. "Weimar" for "Weimar Republic")
  if (oTokens.length === 1) {
    return matchedOfficial === 1 && studentPrecision >= 0.45;
  }
  if (oTokens.length === 2) {
    if (matchedOfficial === 2 && studentPrecision >= 0.45) return true;
    const distinctive = oTokens.filter((t) => !GENERIC_NOUNS.has(t.raw) && !GENERIC_NOUNS.has(t.stem));
    if (
      distinctive.length === 1 &&
      sTokens.some((st) => tokensMatch(st, distinctive[0])) &&
      studentPrecision >= 0.45
    ) {
      return true;
    }
    return false;
  }

  // For longer official answers (>= 3 key tokens), reward covering core meaning even if extra elaboration is omitted
  if (oTokens.length >= 6) {
    return officialCoverage >= 0.48 && studentPrecision >= 0.35;
  }
  return officialCoverage >= 0.58 && studentPrecision >= 0.4;
}

/**
 * Deterministic rough answer checker used when no AI key is configured or AI is unavailable.
 * Ignores small typos (including swapped & doubled letters), missing punctuation/accents/contractions,
 * and common similar-meaning words/phrases while guarding against wrong numbers, negation flips,
 * and antonym/confusable pairs.
 */
export function smartSemanticFallbackCheck(studentAnswer: string, officialAnswer: string): boolean {
  if (fastLocalQuizCheck(studentAnswer, officialAnswer)) return true;

  if (checkTokenOverlap(studentAnswer, officialAnswer)) return true;

  // Also test parenthetical-stripped and sub-parts separately so extra definitions don't dilute coverage
  const noParen = officialAnswer.replace(/\([^)]*\)/g, ' ').trim();
  if (noParen && noParen !== officialAnswer && checkTokenOverlap(studentAnswer, noParen)) {
    return true;
  }

  const parts = officialAnswer
    .split(/\s*(?:;|\/|\bor\b|\s+[-–—]\s+)\s*/i)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);
  if (parts.length > 1 && parts.some((p) => checkTokenOverlap(studentAnswer, p))) {
    return true;
  }

  return false;
}
