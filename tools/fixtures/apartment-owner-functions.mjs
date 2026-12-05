import vm from 'node:vm';

// A mounted HomeApartmentLiveView hoists its function declarations into the
// same scope as its callbacks. Give extracted callbacks the same bindings.
export function installApartmentOwnerFunctions(owner, text, context) {
  const declarations = owner.body.body.filter(statement => statement.type === 'FunctionDeclaration');
  vm.runInContext(declarations.map(text).join('\n'), context, { timeout: 1000 });
}
