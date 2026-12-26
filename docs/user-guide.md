# User guide

A short manual for finding your way in the app. It uses the demo database, so you need no data of your own and no LCA background. For the code, see the [project map](project-map.md).

- [Start](#start)
- [The window](#the-window)
- [A ten-minute tour](#a-ten-minute-tour)
- [The screens](#the-screens)
- [How do I …?](#how-do-i-)
- [Keyboard](#keyboard)
- [Words you will meet](#words-you-will-meet)
- [When something goes wrong](#when-something-goes-wrong)

## Start

```sh
npm ci
npm run demo-db -- demo.db
npm start
```

In the app, press **Open database…** in the top bar and choose `demo.db`. Everything in it is made up. To start over, close the app, delete the file and make it again.

## The window

| Where      | What                                                                                                             |
| ---------- | ---------------------------------------------------------------------------------------------------------------- |
| Top bar    | **Open database…**, **New database…**, **Undo**, **Redo**, the theme and **Settings**. One database is one file  |
| Left menu  | The six screens: **Explorer**, **Methods**, **Calculations**, **Results**, **Data**, **Assistant**               |
| Status bar | Which database file is open, and the versions of the database format and the app                                 |
| Help menu  | **Open logs folder** and **Save issue report…**. Run from the source, the View menu also has the developer tools |

The usual way through the app is left to right in this line:

```
Data (import)  →  Explorer (build the product)  →  Calculations (say what to calculate)  →  Results
```

## A ten-minute tour

The demo describes a made-up _Widget_: 0.4 kg of steel, one box and 2 kWh of electricity.

### 1. Calculate something

1. Open **Calculations** and click **Widget analysis**.
2. Press **Calculate**, or Ctrl+Enter.

![A calculation setup: name, Analyze or Compare, products, parameter sets, method and options](images/setup.png)

A _setup_ says what to calculate: which product and how much of it, with which method. The result opens by itself, with a single score of **0.2593 Pt** next to its name.

### 2. Read the result

![The Characterisation tab of Widget analysis: a bar chart and a table with one column per input](images/result.png)

Open the **Characterisation** tab. Each row is an impact, such as climate change. **Total** is the whole widget. The columns after it split that total: the widget's own emissions first, then each direct input with everything behind it. So 1 of the 2.126 kg CO2 eq comes from electricity.

Now open **Network**. It shows the same result as a chain of processes. A thicker line carries more of the impact, and steel, at 93.1 %, is what matters most for the single score.

![The Network tab: Widget at the top, with Box, Electricity and Steel below it](images/network.png)

### 3. Change a number and calculate again

1. Open **Explorer**, unfold **Demo project** in the tree and click **Parameters**.
2. Change the value of `steel_mass` from 0.4 to 0.8 and save with Ctrl+S.
3. Go back to **Calculations → Widget analysis** and press Ctrl+Enter.

The single score is now **0.4739 Pt**. Press **Undo** in the top bar to get the old value back. It undoes saved changes too. The results you already have stay as they were.

### 4. See where the number is used

In **Explorer**, search for `Widget` and click **Widget production**.

![The process editor: documentation, products, and a section for each kind of input and emission](images/process.png)

A process lists what goes in and what comes out. Under **Materials and fuels**, the amount of steel isn't a number but the name `steel_mass`. Every amount can be a formula like that, for example `steel_mass * 1.1`.

### 5. Compare values without changing the data

1. In **Widget analysis**, press **Add parameter…**, tick `steel_mass` and press **Add parameter**.
2. Press **Add set** twice. The first set, "Baseline", keeps 0.4; give the second one 0.8.
3. Calculate. Each set is a column of the result, and the stored value stays 0.4.

## The screens

### Explorer

Holds the libraries with their processes and product stages.

- A library marked **project** can be edited. The others are read-only: open an item there and press **Copy to project** to work on a copy.
- A project also has **Goal and scope**, **Libraries** (which libraries it uses, and which come first), **Parameters** and **Interpretation**.
- **Copy**, **Used by** and **Delete** act on the open item. **Used by** lists what would be affected by a change.
- **Analyze** in an editor opens a new setup for that product. For several products, Ctrl+click them in the tree and press **Compare**.
- An editor keeps unsaved changes when you go to another screen. Closing the app with unsaved changes asks first.

**Product stages** describe a product's life on top of processes:

| Stage             | What it is                                                                |
| ----------------- | ------------------------------------------------------------------------- |
| Assembly          | A product built from materials, other assemblies and processes            |
| Life cycle        | An assembly with its use, its end of life and possibly other life cycles  |
| Disposal scenario | Splits a discarded product between waste scenarios, disassembly and reuse |
| Disassembly       | Takes a product apart and sends its parts to their own disposal           |
| Reuse             | Gives credit for a product that is used again                             |

### Methods

The impact assessment methods in the database, with their categories and factors. To change factors, copy a method to a project first.

### Calculations

The saved setups. The choices in a setup:

| Choice                         | Meaning                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| **Analyze** or **Compare**     | Analyze explains one result, with a column per input. Compare puts products next to each other                |
| **Parameter sets**             | Calculates once per set of values                                                                             |
| **Method** and its set         | Without a method you get only the inventory. The normalisation and weighting set is needed for a single score |
| **Options**                    | Show the inventory per sub-compartment; leave out infrastructure or long-term emissions                       |
| **Map flows when calculating** | Translates names of substances between imported data and the method. Data made in the app doesn't need it     |
| **Libraries used for linking** | The order that decides when several libraries supply the same product                                         |

The last two rows count for this calculation only; they aren't saved with the setup.

**Calculate** works on a setup you haven't saved, but it reads processes and parameters as they are **saved**.

### Results

| Tab                      | Shows                                                                                        |
| ------------------------ | -------------------------------------------------------------------------------------------- |
| **Inventory**            | Every substance taken from or released to nature                                             |
| **Characterisation**     | The inventory turned into impacts, such as kg CO2 eq                                         |
| **Damage**               | Impacts grouped into damage, such as human health                                            |
| **Normalisation**        | Impacts relative to a reference                                                              |
| **Weighting**            | Normalised impacts times their weights                                                       |
| **Single score**         | The weighted impacts as one bar per column                                                   |
| **Process contribution** | How much each process causes itself, without its inputs                                      |
| **Tree**, **Network**    | How the impact runs through the chain. The cut-off only hides small parts                    |
| **Checks**               | Substances the method has no factor for, and materials without a waste type. Look here first |

A tab appears only when the method has that step. **Export XLSX** and **Export CSV** save the tables, **Copy chart** and **Save chart…** the picture. Click the line under the title for the details of the calculation, and **Diagnostics** for its warnings.

The app keeps the newest five results until you close it or open another database. Export what you want to keep. An older one offers **Calculate again**.

### Data

| Tab           | What it is for                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------- |
| **Catalog**   | Open databases with their licences. Some download directly, some need an account at the publisher       |
| **Import**    | Reads a file in steps: file, preview, flow mapping, destination. Nothing is stored before the last step |
| **History**   | What was imported, with its warnings                                                                    |
| **Libraries** | Rename and delete libraries, and save the blank Excel templates                                         |

Which files work, and in which order to import them, is in [import formats](import-formats.md).

### Assistant and Settings

The assistant is optional and off. It needs an API key of your own, which you enter in **Settings**. It only makes proposals, and nothing changes until you accept one. The rest of the app works without it and without a network.

## How do I …?

| I want to …                               | Do this                                                                                                                 |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Make my own product                       | Explorer: **New project…**, then **New process**. Add a product and its inputs, and save                                |
| Change a process in a read-only library   | Open it and press **Copy to project**                                                                                   |
| Enter many processes at once              | Data → Libraries: **Save blank process template**, fill it in with Excel, then import it                                |
| Bring in my own characterisation factors  | The same with **Save blank CF table template**                                                                          |
| Use a value in several places             | Add a parameter to the process or the project and write its name as the amount                                          |
| See why a number is so high               | Results: **Network** or **Tree** for the chain, **Process contribution** for the biggest processes                      |
| Find out which substances cause an impact | Results → **Inventory**, and choose an impact under **Indicator** instead of **Amount**                                 |
| Use the same method for every new setup   | Choose it in a setup and press **Make default for "…"**                                                                 |
| Get rid of a change I saved               | **Undo** in the top bar                                                                                                 |
| Calculate without the app                 | `npm run calc -- "Widget analysis" --db demo.db`, or `npm run engine` with a JSON file (see the [README](../README.md)) |

## Keyboard

On a Mac, use ⌘ instead of Ctrl.

| Keys                    | Does                                                         |
| ----------------------- | ------------------------------------------------------------ |
| Ctrl+S                  | Saves the open editor or setup                               |
| Ctrl+Enter              | Calculates the open setup                                    |
| Esc                     | Cancels a running calculation                                |
| Ctrl+Z                  | Undoes: first in the open editor, then the last saved change |
| Ctrl+Y or Ctrl+Shift+Z  | Redoes                                                       |
| Arrow keys              | Move through the tree and between the result tabs            |
| Ctrl+click, Shift+click | Select several items in the tree, for **Compare**            |

## Words you will meet

| Word                 | Meaning                                                                                                     |
| -------------------- | ----------------------------------------------------------------------------------------------------------- |
| Process              | One step, such as making steel: what it uses, what it makes and what it emits                               |
| Product              | What a process makes. Processes are linked by the names of their products                                   |
| Elementary flow      | A substance taken from or released to nature, such as carbon dioxide to air                                 |
| Inventory            | The sum of all elementary flows for what you calculate                                                      |
| Characterisation     | Converting the inventory to a common unit per impact. 1 kg of methane counts as 28 kg CO2 eq in the demo    |
| Method               | The factors for characterisation and the steps after it                                                     |
| Pt                   | Points: the unit of the single score. It depends on the method's weights, so compare only within one method |
| Allocation           | How a process that makes several products shares its impacts among them, in percent                         |
| Avoided product      | Something that no longer has to be made elsewhere. It counts as a credit, a negative number                 |
| Unit, system process | A unit process shows its inputs. A system process is already added up and shows only its elementary flows   |
| Cut-off              | A limit below which a chart or table hides rows. The calculation always includes everything                 |
| p                    | Pieces                                                                                                      |

## When something goes wrong

- **A calculation stops.** The message lists every problem it found. "No process provides …" means that an input names a product none of the chosen libraries has: check the spelling, and the libraries in the setup.
- **An impact is 0 or too low.** Open **Checks**. The method may not know the names of the substances. For imported data, choose **Accepted rules and proposals** under **Map flows when calculating**.
- **A field has a red message.** Saving waits until it is solved.
- **A change has no effect.** Save it, then calculate again. An open result doesn't follow later changes.
- **The app misbehaves.** **Help → Open logs folder** has the log. **Save issue report…** puts the log and the version numbers in a zip file, without your data. Look through it before you share it.
