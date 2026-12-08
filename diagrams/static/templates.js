// Starting points for every kind of diagram. Text ones are Mermaid.
export const text = [
  ["Flowchart", "Steps and decisions", "flowchart TD\n    A[Request received] --> B{Approved?}\n    B -- Yes --> C[Do the work]\n    B -- No --> D[Explain why]\n    C --> E([Done])\n    D --> E"],
  ["Decision tree", "Choose a path", "flowchart LR\n    Q1{Personal data?} -- Yes --> Q2{Leaves the country?}\n    Q1 -- No --> OK([Normal handling])\n    Q2 -- Yes --> L([Legal review])\n    Q2 -- No --> R([Record it])"],
  ["Swimlanes", "Who does what", "flowchart LR\n    subgraph Customer\n      A[Place order]\n    end\n    subgraph Sales\n      B[Check stock]\n    end\n    subgraph Warehouse\n      C[Ship]\n    end\n    A --> B --> C"],
  ["Sequence", "Messages over time", "sequenceDiagram\n    autonumber\n    actor U as User\n    participant A as App\n    participant D as Database\n    U->>A: Sign in\n    A->>D: Look up account\n    D-->>A: Account\n    alt password correct\n      A-->>U: Welcome\n    else wrong\n      A-->>U: Try again\n    end"],
  ["Class", "Types and relations", "classDiagram\n    class Account {\n      +String owner\n      +deposit(amount)\n    }\n    class SavingsAccount {\n      +Float rate\n    }\n    Account <|-- SavingsAccount\n    Customer \"1\" --> \"*\" Account : holds"],
  ["State", "States and transitions", "stateDiagram-v2\n    [*] --> Draft\n    Draft --> Review: submit\n    Review --> Draft: changes\n    Review --> Approved: approve\n    Approved --> [*]"],
  ["Entity relationship", "Database tables", "erDiagram\n    CUSTOMER ||--o{ ORDER : places\n    ORDER ||--|{ LINE : contains\n    PRODUCT ||--o{ LINE : \"ordered in\"\n    CUSTOMER {\n      int id PK\n      string name\n    }"],
  ["User journey", "Experience by step", "journey\n    title Filing an expense\n    section Prepare\n      Find receipt: 2: Employee\n      Scan it: 4: Employee\n    section Approve\n      Review: 3: Manager\n      Pay: 5: Finance"],
  ["Gantt", "Schedule", "gantt\n    title Project plan\n    dateFormat YYYY-MM-DD\n    section Design\n    Research      :done, a1, 2027-01-04, 10d\n    Prototype     :active, a2, after a1, 15d\n    section Build\n    Implementation: a3, after a2, 30d\n    Launch        :milestone, after a3, 0d"],
  ["Timeline", "Events in order", "timeline\n    title Case chronology\n    2026-01-12 : Contract signed\n    2026-03-02 : First delivery : Defect reported\n    2026-06-20 : Formal notice\n    2026-09-01 : Claim filed"],
  ["Mind map", "Ideas as branches", "mindmap\n  root((Investigation))\n    Sources\n      Documents\n      Interviews\n    Money\n      Accounts\n      Companies\n    Timeline"],
  ["Venn", "Overlapping sets", "venn-beta\n    title \"What to build\"\n    set Useful\n    set Feasible\n    set Wanted\n    union Useful,Feasible\n    union Useful,Wanted\n    union Feasible,Wanted\n    union Useful,Feasible,Wanted[\"Build it\"]"],
  ["Quadrant", "Two-by-two matrix", "quadrantChart\n    title Priorities\n    x-axis Low effort --> High effort\n    y-axis Low value --> High value\n    quadrant-1 Plan\n    quadrant-2 Do now\n    quadrant-3 Maybe\n    quadrant-4 Avoid\n    Reports: [0.7, 0.8]\n    Dark mode: [0.2, 0.35]\n    Import: [0.35, 0.75]"],
  ["Pie", "Shares of a whole", "pie showData\n    title Spend by team\n    \"Engineering\" : 52\n    \"Sales\" : 28\n    \"Operations\" : 20"],
  ["Bar and line chart", "Values over categories", "xychart-beta\n    title \"Revenue\"\n    x-axis [Q1, Q2, Q3, Q4]\n    y-axis \"CAD (thousands)\" 0 --> 120\n    bar [40, 65, 80, 110]\n    line [35, 60, 85, 100]"],
  ["Sankey", "Flows of quantity", "sankey-beta\nRevenue,Costs,60\nRevenue,Profit,40\nCosts,Salaries,35\nCosts,Rent,15\nCosts,Other,10"],
  ["Requirements", "Requirements and tests", "requirementDiagram\n    requirement login {\n      id: 1\n      text: Users must sign in\n      risk: high\n      verifymethod: test\n    }\n    element auth_service {\n      type: service\n    }\n    auth_service - satisfies -> login"],
  ["Git graph", "Branches and merges", "gitGraph\n    commit\n    branch feature\n    checkout feature\n    commit\n    commit\n    checkout main\n    commit\n    merge feature\n    commit tag: \"v1.0\""],
  ["C4 context", "System and its users", "C4Context\n    title System context\n    Person(user, \"Customer\", \"Uses the portal\")\n    System(portal, \"Portal\", \"Orders and invoices\")\n    System_Ext(bank, \"Bank\", \"Payments\")\n    Rel(user, portal, \"Uses\")\n    Rel(portal, bank, \"Sends payments to\")"],
  ["Block", "Blocks in a grid", "block-beta\n  columns 3\n  Client space Server\n  space:3\n  Cache space db[(\"Records\")]\n  Client --> Server\n  Server --> db\n  Server --> Cache"],
  ["Packet", "Bit layout of a header", "packet-beta\n0-15: \"Source port\"\n16-31: \"Destination port\"\n32-63: \"Sequence number\"\n64-95: \"Acknowledgement number\"\n96-99: \"Offset\"\n100-105: \"Reserved\"\n106-111: \"Flags\"\n112-127: \"Window\""],
  ["Kanban", "Work by column", "kanban\n  todo[To do]\n    t1[Write the brief]\n  doing[In progress]\n    t2[Build the prototype]\n  done[Done]\n    t3[Interview users]"],
  ["Architecture", "Services and links", "architecture-beta\n    group cloud(cloud)[Office]\n    service db(database)[Database] in cloud\n    service app(server)[App server] in cloud\n    service files(disk)[Files] in cloud\n    service edge(internet)[Internet]\n    edge:R --> L:app\n    app:R --> L:db\n    app:B --> T:files"],
  ["Radar", "Compare on several axes", "radar-beta\n  title Vendor comparison\n  axis cost[\"Cost\"], security[\"Security\"], support[\"Support\"], speed[\"Speed\"], fit[\"Fit\"]\n  curve a[\"Vendor A\"]{4, 3, 5, 2, 4}\n  curve b[\"Vendor B\"]{3, 5, 2, 4, 3}\n  max 5"],
  ["Treemap", "Nested sizes", "treemap-beta\n\"Budget\"\n    \"Product\"\n        \"Engineering\": 60\n        \"Design\": 15\n    \"Business\"\n        \"Sales\": 20\n        \"Legal\": 8"],
  ["Fishbone", "Causes of a problem", "ishikawa-beta\n    Late delivery\n    People\n        Short staffed\n        Training\n    Process\n        Manual approval\n    Equipment\n        Old scanner"],
];

// Canvas starting points: shapes are [id, shape, x, y, w, h, label].
const make = (shapes, links = []) => ({
  shapes: shapes.map(([id, shape, x, y, w, h, label]) => ({ id, shape, x, y, w, h, label, color: "blue" })),
  links: links.map(([from, to, label = "", arrow = true], i) => ({ id: "l" + i, from, to, label, arrow })),
});

export const canvas = [
  ["Blank canvas", "Start from nothing", make([])],
  ["Org chart", "People and reporting lines", make([["a", "rounded", 300, 40, 180, 60, "Chief executive"], ["b", "rounded", 80, 180, 180, 60, "Operations"], ["c", "rounded", 300, 180, 180, 60, "Finance"], ["d", "rounded", 520, 180, 180, 60, "Technology"]], [["a", "b", "", false], ["a", "c", "", false], ["a", "d", "", false]])],
  ["Ownership chart", "Companies and holdings", make([["p", "person", 120, 40, 70, 90, "A. Martin"], ["h", "rect", 320, 50, 180, 70, "Holdco Inc."], ["o", "rect", 320, 220, 180, 70, "Opco Ltd."], ["t", "ellipse", 570, 220, 160, 70, "Family trust"]], [["p", "h", "100%"], ["h", "o", "75%"], ["t", "o", "25%"]])],
  ["Network diagram", "Devices and connections", make([["i", "cloud", 300, 30, 170, 90, "Internet"], ["f", "firewall", 340, 170, 90, 70, "Firewall"], ["s", "rect", 325, 290, 120, 50, "Switch"], ["w", "server", 120, 390, 80, 100, "Web server"], ["d", "cylinder", 340, 390, 90, 100, "Database"], ["l", "rect", 560, 400, 120, 70, "Laptops"]], [["i", "f", "", false], ["f", "s", "", false], ["s", "w", "", false], ["s", "d", "", false], ["s", "l", "", false]])],
  ["SWOT", "Strengths to threats", make([["s", "rect", 40, 40, 300, 200, "Strengths"], ["w", "rect", 360, 40, 300, 200, "Weaknesses"], ["o", "rect", 40, 260, 300, 200, "Opportunities"], ["t", "rect", 360, 260, 300, 200, "Threats"]])],
  ["Decision matrix", "Options against criteria", make([..."Option,Cost,Risk,Speed,A,Low,Medium,Fast,B,High,Low,Slow".split(",").map((label, i) => ["c" + i, "rect", 60 + (i % 4) * 150, 60 + Math.floor(i / 4) * 60, 150, 60, label])])],
  ["Flow of money", "Who pays whom", make([["a", "document", 60, 80, 150, 80, "Invoice"], ["b", "rect", 300, 80, 150, 70, "Company A"], ["c", "rect", 560, 80, 150, 70, "Company B"], ["n", "note", 300, 220, 200, 90, "Dated two days before registration"]], [["b", "c", "$48,000"], ["a", "b", ""]])],
];
