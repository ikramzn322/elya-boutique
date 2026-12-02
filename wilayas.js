// Les 58 wilayas numérotées, puis les 11 nouvelles wilayas
const NUMBERED = [
    'Adrar', 'Chlef', 'Laghouat', 'Oum El Bouaghi', 'Batna', 'Béjaïa', 'Biskra', 'Béchar', 'Blida', 'Bouira',
    'Tamanrasset', 'Tébessa', 'Tlemcen', 'Tiaret', 'Tizi Ouzou', 'Alger', 'Djelfa', 'Jijel', 'Sétif', 'Saïda',
    'Skikda', 'Sidi Bel Abbès', 'Annaba', 'Guelma', 'Constantine', 'Médéa', 'Mostaganem', "M'Sila", 'Mascara', 'Ouargla',
    'Oran', 'El Bayadh', 'Illizi', 'Bordj Bou Arréridj', 'Boumerdès', 'El Tarf', 'Tindouf', 'Tissemsilt', 'El Oued', 'Khenchela',
    'Souk Ahras', 'Tipaza', 'Mila', 'Aïn Defla', 'Naâma', 'Aïn Témouchent', 'Ghardaïa', 'Relizane', "El M'Ghair", 'El Menia',
    'Ouled Djellal', 'Bordj Badji Mokhtar', 'Béni Abbès', 'Timimoun', 'Touggourt', 'Djanet', 'In Salah', 'In Guezzam',
  ];
  
  const NEW_WILAYAS = [
    'Aflou', 'Aïn Oussara', 'Barika', 'Bir El Ater', 'Bou Saâda', 'El Abiodh Sidi Cheikh',
    'El Aricha', 'El Kantara', 'Ksar Chellala', 'Ksar El Boukhari', 'Messaad',
  ];
  
  module.exports = [
    ...NUMBERED.map((name, i) => ({ code: String(i + 1).padStart(2, '0'), name })),
    ...NEW_WILAYAS.map(name => ({ code: null, name })),
  ];