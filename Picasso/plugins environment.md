#### plugins environment

##### environment interfaces

- context
- Data
- env

definition

##### context

context is a variable that represents the actual window reference of the canvas

##### Data

is a storage space and it has a multiple methods

- set(key, value)

storages data and `value` can hold any type of data like Strings, Numbers, Objects, Arrays , but not interfaces like `HTMLDivElement` because it's references not a primary structure

- get(key)

returns the key's value

- remove(key)

removes the key

- has(key)

insures that the there's no existing keys holding special name assuming confidents

- key()

returns an array of existing keys

- Data()

represents the current storage's state as an object

```
 {
   name: "Ana",
   api_key: "tuwb92772-8"
 }
```

and it's an interactive interface wish means you can use regular JavaScript expression reather than methods while still interact with the actual plugin's state

```
const data = env.Data.Data();

data.age = 90; // assigns the key
delete data; // removes the key
```

#### env

```
{
  targetElement: HTMLElement
  targetRule: CSSStyleDeclaration
  cssRules: Array
  event: Event
}
```

env is an state object that represents the current state of the canvas like selected element's context and more additional information let's brake it down 

- targetElement

represents the actual selected DOM node's reference where you can interact with DOM

- targetRule

represents the strongest matched rule of the element

if there's many rules that matched this element, the system automatically chooses the strongest one based on cascade, wich means if there's 8 rules atches the element , the index will be `rules[rules.length - 1]` Wich it's 7 and that's how Picasso bypass cascading


#### Global scoop functions

- cssomOf()

it's a function takes an HTMLElement as a single argument and returns an array of objects that represents the rules

`[Object, Object, Object]`

the structure is something like

```
 {
   rule: [object CSSStyleRule],
   selectorText: ".btn:active",
   styleSheet: [object CSSStyleSheet] or [object CSSMediaRule], or whatever the parent is
   index: 5,
   isPseudo: true
 }
```

- rule

the actual rule's reference

- styleSheet

the rules parent sush  [object CSSStyleSheet] or [object CSSMediaRule] or whatever the parent is

- index

the rule's number (index) in the sheet's cascade wich is useful to calculate cascading

- isPseudo

it's a Boolean value (true/false) that tells us if the are pseudo rule like `.btn:hover` or not like `.btn`