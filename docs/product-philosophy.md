# StillOn product philosophy

## 1. Keep StillOn lightweight

A workspace should open instantly, even on a modest computer. Someone opening it at their desk or from a phone should be able to pick up their work straight away.

**Local-first, Connect-optional.** A person at the computer can open the WebUI and use the local Agent API directly, even when Connect is unavailable. Remote access adds a way to reach the same work.

Keep StillOn small in scope, too. Leave to coding agents the work they are built to do. When an agent learns to do that work better, people using StillOn should benefit directly.

## 2. Build each workspace around a kind of work

The workspace holds the information that gives a particular job its context. A financial analyst needs the company’s figures, the assumptions behind them and the method the team uses to reconcile them. A designer needs the client’s brief, original artwork and decisions from earlier reviews. These materials reduce uncertainty about what a good result looks like. They can take the form of numbers, written methods, images, recordings or finished documents.

We expect AI models and coding agents to improve rapidly. Even a highly capable agent needs access to the facts and decisions unique to the work. StillOn gives those materials a lasting home in the workspace. As the agent works, it leaves its findings, decisions and outputs alongside the sources. When a stronger model becomes available, a person can switch to it and run the task again with everything the team has learned so far.

## 3. Help people and agents work together through documents

StillOn is designed for people whose work produces documents. Designers deliver slide decks and design files. Finance and business analysts deliver spreadsheets and reports. Consultants deliver documents their clients can use. These files are the work people need to find, open, revise and share.

People should be able to organize a workspace in familiar folders and recognize the current deliverable without having to learn Git. A person returning to a project should be able to see what they contributed, what the agent changed and what still needs their judgment. An agent joining the same workspace should be able to discover the available materials, understand its assignment and pick up where the last person or agent left off.

## How the three principles guide architecture

**Capability-first, Interface-independent.** A person can start a report in
the browser, ask an agent to revise it and open the result in the original
conversation. An authorized integration should be able to request the same
operation without driving the browser. Keep the workspace context, file rules
and meaning of each action consistent across these paths. Give each caller
only the access granted for that action.

Together with **Local-first, Connect-optional**, this keeps the local path
short and lets developers build their own interfaces. See the
[capability and permission matrix](capabilities.md) for current coverage.
